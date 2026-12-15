import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const [output, width = '1280'] = process.argv.slice(2);
const engine = process.env.AIM_ENGINE ?? 'chromium';
const { chromium, webkit } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py',
  '--freshness', '--live', '--other-person', '--wiki-keeper-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), engine,
  width, writes: [], pageErrors: [], failure: null };
let browser, failure;
try {
  const { origin, actor } = await control({ method: 'ready' });
  const fixtures = await control({ method: 'wiki_keeper_setup' });
  const phone = width === '390';
  browser = engine === 'webkit' ? await webkit.launch() : await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const reads = [];
  const newPage = async () => {
    const page = await browser.newPage({ viewport: { width: Number(width), height: 900 }, colorScheme: 'dark',
      reducedMotion: 'reduce', ...(phone ? { isMobile: true, hasTouch: true } : {}) });
    await page.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
    page.setDefaultTimeout(12000);
    page.on('pageerror', error => report.pageErrors.push(error.message));
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/view') reads.push(request.postDataJSON().name);
    });
    return page;
  };
  const page = await newPage();
  let loseReceipt = false;
  await page.route('**/api/command', async route => {
    const write = route.request().postDataJSON();
    if (write.kind !== 'wiki.update') return route.continue();
    report.writes.push(write);
    if (!loseReceipt) return route.continue();
    loseReceipt = false;
    const response = await route.fetch();
    assert.equal((await response.json()).status, 'committed');
    await route.fulfill({ response, json: {
      instance_id: write.instance_id, operation_id: write.operation_id, kind: write.kind, recorded: false,
      status: 'unknown', error: { message: 'The keeper confirmation was interrupted.' },
    } });
  });

  const wiki = page.locator('.wiki-page-frame');
  const line = wiki.locator('.wiki-keeper');
  const picker = page.getByRole('menu', { name: 'Choose Wiki keeper' });
  const row = name => picker.getByRole('menuitemcheckbox', { name, exact: true });
  const trigger = label => line.getByRole('button', { name: label, exact: true });
  const notice = page.locator('.kept-dossier-toast');
  const undo = () => notice.getByRole('button', { name: 'Undo', exact: true }).click();
  const blank = 'No one keeps this wiki yet · Choose';
  const keeps = name => 'Kept by ' + name;
  const readKeeper = async wikiId => (await control({ method: 'agent_view', actor, name: 'knowledge_wiki',
    args: { wiki_id: wikiId } })).wiki.keeper_id;
  const atTopic = async (topic, target = page) => {
    await target.goto(origin + '/?topic=' + topic);
    await target.locator('body[data-ready=true]').waitFor();
    await target.getByRole('tab', { name: /^Knowledge/ }).click();
  };
  const openWiki = name => page.getByRole('button', { name, exact: true }).click();
  const choose = async (label, option) => {
    await trigger(label).click();
    await row(option).click();
  };
  await atTopic('t1');
  await openWiki('Family records');
  await trigger(blank).waitFor();
  assert.equal(reads.filter(name => name === 'knowledge_wiki_setup').length, 0);
  await control({ method: 'wiki_keeper_touch_topic' });
  const closedColor = await trigger(blank).evaluate(button => getComputedStyle(button).color);
  const keeperStyle = () => trigger(blank).evaluate(button => {
    const { backgroundColor, color, textDecorationLine } = getComputedStyle(button);
    return { backgroundColor, color, textDecorationLine };
  });
  const emphasized = { backgroundColor: 'rgba(0, 0, 0, 0)', color: closedColor, textDecorationLine: 'underline' };
  if (!phone) {
    await trigger(blank).hover();
    assert.deepEqual(await keeperStyle(), emphasized);
  }
  await trigger(blank).press('Enter');
  await picker.waitFor();
  assert.deepEqual(await keeperStyle(), emphasized);
  assert.deepEqual(await picker.getByRole('menuitemcheckbox').allTextContents(), ['Avery', 'Robin', 'No one']);
  assert.equal(await row('No one').getAttribute('aria-checked'), 'true');
  await page.screenshot({ path: join(output, 'picker.png') });
  await row('Avery').click();
  await trigger(keeps('Avery')).waitFor();
  const keeperNotice = notice.filter({ hasText: 'Avery keeps this wiki now' });
  await keeperNotice.waitFor();
  assert.equal(await readKeeper(fixtures.keeps), 'fixture-keeper-a');
  if (!phone) {
    const sheet = page.getByRole('dialog', { name: 'New page' });
    const name = sheet.getByLabel('Name', { exact: true });
    const cancel = sheet.getByRole('button', { name: 'Cancel', exact: true });
    const discard = notice.filter({ hasText: 'Page draft discarded' });
    await wiki.getByRole('button', { name: '＋ New page', exact: true }).click();
    await name.fill('Keeper handover draft');
    await cancel.click();
    await discard.waitFor();
    const kept = await keeperNotice.boundingBox();
    const draft = await discard.boundingBox();
    assert.ok(kept.y + kept.height <= draft.y);
    await keeperNotice.getByRole('button', { name: 'Undo', exact: true }).click();
    await trigger(blank).waitFor();
    await discard.getByRole('button', { name: 'Undo', exact: true }).click();
    assert.equal(await name.inputValue(), 'Keeper handover draft');
    await name.fill('');
    await cancel.click();
    await sheet.waitFor({ state: 'hidden' });
    report.draftAndKeeperUndo = true;
  } else {
    await undo();
  }
  await trigger(blank).waitFor();
  assert.equal(await readKeeper(fixtures.keeps), null);

  await choose(blank, 'Avery');
  await trigger(keeps('Avery')).click();
  assert.equal(await row('Avery').getAttribute('aria-checked'), 'true');
  await row('Robin').click();
  await trigger(keeps('Robin')).waitFor();
  assert.equal(await readKeeper(fixtures.keeps), 'fixture-keeper-b');
  await choose(keeps('Robin'), 'No one');
  await trigger(blank).waitFor();
  await undo();
  await trigger(keeps('Robin')).waitFor();
  assert.equal(await readKeeper(fixtures.keeps), 'fixture-keeper-b');

  loseReceipt = true;
  await choose(keeps('Robin'), 'Avery');
  await line.getByRole('button', { name: 'Retry keeper change' }).click();
  await notice.getByRole('status').filter({ hasText: 'Avery keeps this wiki now' }).waitFor();
  assert.deepEqual(report.writes.at(-2), report.writes.at(-1));
  assert.equal(await readKeeper(fixtures.keeps), 'fixture-keeper-a');
  await control({ method: 'wiki_keeper_change', wiki_id: fixtures.keeps, keeper_id: null });
  await undo();
  await line.getByRole('status').filter({ hasText: /revision|changed/i }).waitFor();
  assert.equal(await readKeeper(fixtures.keeps), null);
  await trigger(blank).waitFor();

  await page.waitForLoadState('networkidle');
  await wiki.getByRole('button', { name: '‹ Wikis' }).click();
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Coastal research Learns' }).click();
  await trigger('Researched by Robin').waitFor();
  await wiki.locator('.wiki-contents-row').getByText('Coastal research', { exact: true }).click();
  await wiki.getByRole('heading', { name: 'Which birds return to the coast in June?', exact: true }).waitFor();
  assert.equal(await wiki.getByRole('heading', { name: 'Open questions', exact: true }).count(), 0);
  await trigger('Researched by Robin').waitFor();
  await page.screenshot({ path: join(output, 'learns.png') });
  assert.equal(await readKeeper(fixtures.learns), 'fixture-keeper-b');
  if (!phone) {
    await page.waitForLoadState('networkidle');
    const button = trigger('Researched by Robin');
    const name = await button.locator('strong').elementHandle();
    const box = await button.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    try {
      // The unchanged Contents count is painted on each refresh, independently of the keeper line.
      await wiki.locator('.wiki-contents-count').evaluate(count => {
        const observer = new MutationObserver(() => {
          count.dataset.refreshedDuringPress = 'true';
          observer.disconnect();
        });
        observer.observe(count, { childList: true });
      });
      await control({ method: 'wiki_keeper_change', wiki_id: fixtures.keeps, keeper_id: 'fixture-keeper-b',
        operation_id: 'wiki-keeper-held-press' });
      await wiki.locator('[data-refreshed-during-press=true]').waitFor({ state: 'attached' });
      report.heldPress = { contentsRefreshed: true, keeperNamePreserved: await name.evaluate(node => node.isConnected) };
    } finally {
      await page.mouse.up();
      await name.dispose();
    }
    await picker.waitFor();
    report.heldPress.menuOpened = true;
    assert.equal(report.heldPress.keeperNamePreserved, true);
    await page.keyboard.press('Escape');
    await picker.waitFor({ state: 'detached' });
  }
  await choose('Researched by Robin', 'Avery');
  await notice.getByRole('status').filter({ hasText: 'Avery researches this wiki now' }).waitFor();
  await choose('Researched by Avery', 'No one');
  await trigger('No one researches this wiki yet · Choose').waitFor();
  await notice.getByRole('status').filter({ hasText: 'No one researches this wiki now' }).waitFor();
  assert.equal(await readKeeper(fixtures.learns), null);
  await undo();
  await trigger('Researched by Avery').waitFor();
  assert.equal(await readKeeper(fixtures.learns), 'fixture-keeper-a');
  const setupReads = reads.filter(name => name === 'knowledge_wiki_setup').length;
  const reader = await newPage();
  await atTopic(fixtures.reader_topic, reader);
  await reader.getByRole('button', { name: 'Shared records', exact: true }).click();
  const readOnly = reader.locator('.wiki-keeper');
  await readOnly.getByText('Avery').waitFor();
  assert.match(await readOnly.innerText(), /Kept by Avery/);
  assert.equal(await readOnly.getByRole('button').count(), 0);
  assert.equal(reads.filter(name => name === 'knowledge_wiki_setup').length, setupReads);

  if (phone) {
    const { name } = await control({ method: 'wiki_keeper_long_name', wiki_id: fixtures.keeps });
    const named = await newPage();
    await atTopic('t1', named);
    await named.getByRole('button', { name: 'Family records', exact: true }).click();
    const button = named.locator('.wiki-keeper').getByRole('button', { name: keeps(name), exact: true });
    await button.waitFor();
    const fits = element => element.scrollWidth <= element.clientWidth + 1;
    assert.equal(await button.evaluate(fits), true, 'the long keeper name fits the Home button');
    await button.click();
    const currentChoice = named.getByRole('menuitemcheckbox', { name, exact: true });
    assert.equal(await currentChoice.evaluate(fits), true, 'the long name fits the picker');
  }
  assert.ok(report.writes.every(write => [fixtures.keeps, fixtures.learns].includes(write.target.wiki_id) &&
    Object.keys(write.args).join(',') === 'keeper_id'));
  assert.deepEqual(report.pageErrors, []);
} catch (error) {
  failure = error;
  report.failure = error.stack;
} finally {
  await browser?.close();
  fixture.stdin.end();
  const result = await exit;
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  assert.equal(result.code, 0, errors());
}
if (failure) throw failure;
