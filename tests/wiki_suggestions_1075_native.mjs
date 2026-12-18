import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';

const engine = process.env.AIM_ENGINE || 'chromium';
const width = Number(process.argv[3] || 1280);
const output = process.argv[2];
const playwright = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--other-person', '--wiki-suggestions-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const reads = [], commands = [], pageErrors = [], navigationReadCancellations = [];
let browser, page;
const phone = width < 640;
const press = control => phone ? control.tap() : control.click();
const bounded = (promise, description) => Promise.race([promise, delay(10000, null, { ref: false })
  .then(() => { throw Error('Timed out waiting for ' + description); })]);

try {
  const { origin, actor } = await control({ method: 'ready' });
  const { managed, shared } = await control({ method: 'wiki_suggestions_setup' });
  const read = (name, wiki_id) => control({ method: 'agent_view', name, args: { wiki_id }, actor });
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, hasTouch: phone, colorScheme: 'dark' });
  page.setDefaultTimeout(10000);
  let leaving = false;
  const cancelledRead = `Fetch API cannot load ${origin}/api/view due to access control checks.`;
  page.on('pageerror', error => {
    const detail = error.stack ?? error.message;
    if (engine === 'webkit' && leaving && detail.split('\n')[0] === cancelledRead) navigationReadCancellations.push(detail);
    else pageErrors.push(detail);
  });
  page.on('request', request => {
    if (request.url().endsWith('/api/view')) reads.push(request.postDataJSON().name);
    if (request.url().endsWith('/api/command')) commands.push(request.postDataJSON());
  });
  await page.addInitScript(webkit => {
    localStorage.setItem('theseus-look', 'black');
    if (!webkit) return;
    let unloading = false;
    window.addEventListener('pagehide', event => { if (event.isTrusted) unloading = true; }, { capture: true });
    const fetchFromPage = window.fetch;
    window.fetch = (input, options) => {
      // These fixture reloads can cancel a best-effort measurement before the old document closes.
      if (unloading && input === '/api/command' && options?.method === 'POST') {
        let kind;
        try { kind = JSON.parse(options.body)?.kind; } catch { /* Forward unfamiliar requests. */ }
        if (kind === 'performance.record') {
          return Promise.resolve(new Response('{}', {
            headers: { 'Content-Type': 'application/json' },
          }));
        }
      }
      return fetchFromPage(input, options);
    };
  }, engine === 'webkit');
  const openKnowledge = async topic => {
    leaving = true;
    try {
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      await press(page.getByRole('tab', { name: /^Knowledge/ }));
    } finally {
      leaving = false;
    }
  };
  const rail = page.getByRole('complementary', { name: 'Wiki Contents' });
  const openWiki = name => press(page.getByRole('button', { name, exact: true }));
  const proposed = count => rail.getByRole('button', { name: count ? '✦ Proposed · ' + count : '✦ Proposed', exact: true });
  const revealContents = async () => {
    if (!phone) return;
    const toggle = rail.getByRole('button', { name: /^Contents/ });
    if (await toggle.getAttribute('aria-expanded') === 'false') await press(toggle);
  };
  const openProposed = async count => {
    await revealContents();
    await press(proposed(count));
  };
  const queue = page.locator('.wiki-proposal-queue');
  const suggestions = queue.getByRole('region', { name: 'Possible new wikis' });
  const banner = name => suggestions.getByRole('heading', { name, exact: true });
  const later = suggestions.getByRole('button', { name: 'Not now', exact: true });
  const start = suggestions.getByRole('button', { name: 'Start a wiki…', exact: true });
  const dialog = page.getByRole('dialog', { name: 'New wiki', exact: true });
  const name = dialog.getByRole('textbox', { name: 'Name', exact: true });
  const reading = () => read('knowledge_wiki_suggestions', managed.wiki);
  const initialSuggestionReads = () => reads.filter(view => view === 'knowledge_wiki_suggestions').length;

  await openKnowledge(managed.topic_id);
  await openWiki('Household records');
  await revealContents();
  await proposed().waitFor();
  assert.equal(initialSuggestionReads(), 0, 'Wiki Contents did not fetch the suggestions list');
  await openProposed();
  await banner('Shorebirds').waitFor();
  assert.equal(initialSuggestionReads(), 1);
  assert.equal(await suggestions.getByRole('heading', { level: 3 }).count(), 1);
  assert.equal((await reading()).count, 6);
  await queue.getByText(/Facts offered for this Wiki/).waitFor();
  assert.equal(await queue.getByRole('button', { name: /^Ask / }).count(), 0);
  assert.equal(await queue.getByText('Nothing new tonight.', { exact: true }).count(), 0);
  const show = suggestions.getByRole('button', { name: '5 more possible wikis · show', exact: true });
  await show.waitFor();
  await suggestions.getByText('1 fact doesn’t fit Household records’ Keeps', { exact: true }).waitFor();
  await queue.getByText('No facts to review tonight.', { exact: true }).waitFor();
  assert.equal(await queue.getByRole('button', { name: 'Record selected', exact: true }).isVisible(), false);
  await page.screenshot({ path: join(output, 'banner.png') });
  await press(show);
  await press(suggestions.getByRole('button', { name: 'More possible wikis', exact: true }));
  await press(suggestions.getByRole('button', { name: 'Orchard · 1 fact', exact: true }));
  await banner('Orchard').waitFor();
  assert.equal(await suggestions.getByRole('heading', { level: 3 }).count(), 1);
  await press(show);
  await press(suggestions.getByRole('button', { name: 'Shorebirds · 1 fact', exact: true }));
  await banner('Shorebirds').waitFor();

  const holdAcrossRefresh = async (button, otherSuggestion, others) => {
    const count = value => suggestions.getByRole('button', { name: value + ' more possible wikis · show', exact: true });
    const previousCount = count(others + 1), nextCount = count(others);
    await previousCount.waitFor();
    await button.scrollIntoViewIfNeeded();
    const original = await button.elementHandle();
    const box = await button.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    try {
      const parked = control({ method: 'wiki_suggestions_park', name: otherSuggestion, wiki: managed.wiki });
      if (phone) {
        const changed = parked.then(() => read('knowledge_wiki_contents', managed.wiki));
        const response = await page.waitForResponse(async response => {
          if (!response.url().endsWith('/api/view') || !response.ok()) return false;
          const { name, args } = response.request().postDataJSON();
          if (name !== 'knowledge_wiki_contents' || args.wiki_id !== managed.wiki || 'unread_refs' in args) return false;
          return (await response.json()).unread_commit_seq >= (await changed).unread_commit_seq;
        });
        await response.finished();
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.equal(await previousCount.isVisible(), true, 'The old suggestion count stays visible through the phone press');
        assert.equal(await nextCount.isVisible(), false, 'The new count waits for release on the phone');
      } else {
        await parked;
        await nextCount.waitFor();
      }
      assert(await button.evaluate((node, initial) => node === initial, original),
        'The current action stayed in place while a different suggestion was dismissed');
    } finally {
      await page.mouse.up();
      await original.dispose();
    }
    if (phone) await nextCount.waitFor();
  };
  await holdAcrossRefresh(start, 'Garden', 4);
  await name.waitFor();
  assert.equal(await name.inputValue(), 'Shorebirds');
  await press(dialog.getByRole('button', { name: 'Cancel', exact: true }));
  await dialog.waitFor({ state: 'detached' });

  const late = Promise.withResolvers();
  const addLateFact = async route => {
    if (route.request().postDataJSON().kind !== 'knowledge.dismiss_wiki_suggestion') return route.fallback();
    try {
      const fact = await control({ method: 'wiki_suggestions_late', ...managed });
      await route.continue();
      late.resolve(fact);
    } catch (error) {
      late.reject(error);
      await route.abort();
    }
  };
  await page.route('**/api/command', addLateFact);
  let lateFact;
  try {
    await holdAcrossRefresh(later, 'Trail maps', 3);
    lateFact = await bounded(late.promise, 'the late fact');
  } finally {
    await page.unroute('**/api/command', addLateFact);
  }
  const firstDismiss = commands.find(command => command.kind === 'knowledge.dismiss_wiki_suggestion');
  const firstFact = managed.facts.at(-1);
  assert.deepEqual(firstDismiss.args.open_facts, [{ fact_id: firstFact.fact_id, fact_revision: 1 }]);
  await suggestions.getByText('2 facts don’t fit Household records’ Keeps', { exact: true }).waitFor();
  await banner('Shorebirds').waitFor();
  let shorebirds = (await reading()).items[0];
  assert.equal(shorebirds.count, 2);
  assert.deepEqual(shorebirds.open_facts.map(row => row.fact_id), [lateFact.fact_id]);

  const previousToast = await page.locator('.wiki-proposal-notice').filter({ hasText: 'Set aside “Shorebirds”' })
    .last().elementHandle();
  const readHeld = Promise.withResolvers();
  const releaseRead = Promise.withResolvers();
  let holdRefresh = true;
  const holdContents = async route => {
    if (!holdRefresh || route.request().postDataJSON().name !== 'knowledge_wiki_contents') return route.fallback();
    holdRefresh = false;
    readHeld.resolve();
    await releaseRead.promise;
    await route.continue().catch(() => {});
  };
  await page.route('**/api/view', holdContents);
  try {
    const [dismissed] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith('/api/command') &&
        response.request().postDataJSON().kind === 'knowledge.dismiss_wiki_suggestion'),
      press(later),
    ]);
    assert.equal((await dismissed.json()).status, 'committed');
    await bounded(readHeld.promise, 'the held Contents refresh');
    const undoButton = page.locator('.wiki-proposal-notice').filter({ hasText: 'Set aside “Shorebirds”' })
      .getByRole('button', { name: 'Undo', exact: true }).last();
    await page.waitForFunction(previous => [...document.querySelectorAll('.wiki-proposal-notice')].some(
      notice => notice !== previous && notice.textContent.includes('Set aside “Shorebirds”')), previousToast);
    const [request] = await Promise.all([
      page.waitForRequest(request => request.url().endsWith('/api/command') &&
        request.postDataJSON().kind === 'knowledge.undo_wiki_suggestion_dismiss'),
      press(undoButton),
    ]);
    const undo = request.postDataJSON();
    assert.equal(undo.target.operation_id, commands.filter(command =>
      command.kind === 'knowledge.dismiss_wiki_suggestion').at(-1).operation_id);
  } finally {
    releaseRead.resolve();
    await page.unroute('**/api/view', holdContents);
  }
  await page.getByText('Restored “Shorebirds”', { exact: true }).waitFor();
  await banner('Shorebirds').waitFor();
  shorebirds = (await reading()).items[0];
  assert.deepEqual(shorebirds.open_facts.map(row => row.fact_id), [lateFact.fact_id]);
  assert.equal((await read('knowledge_proposed', managed.wiki)).count, 0);

  const createCommands = () => commands.filter(command => command.kind === 'wiki.create');
  await press(start);
  await name.waitFor();
  assert.equal(await name.inputValue(), 'Shorebirds');
  assert.equal(await dialog.getByRole('radio', { name: /Keeps records/ }).isChecked(), true);
  assert.equal(await dialog.getByRole('radio', { name: /Learns a subject/ }).isDisabled(), true);
  await page.screenshot({ path: join(output, 'new-wiki.png') });
  await press(dialog.getByRole('button', { name: 'Cancel', exact: true }));
  await dialog.waitFor({ state: 'detached' });
  assert.equal(createCommands().length, 0);
  await banner('Shorebirds').waitFor();
  const discard = page.locator('.release-toast').filter({ hasText: 'Wiki draft discarded' });
  assert.equal(await discard.count(), 0, 'Cancel left an untouched suggestion ready to start');
  assert.equal(await start.evaluate(button => button === document.activeElement), true);

  await press(start);
  await name.fill('Coastal birds');
  await dialog.getByLabel('Keeps', { exact: true }).fill('Keep the bird counts');
  await press(dialog.getByRole('button', { name: 'Cancel', exact: true }));
  await dialog.waitFor({ state: 'detached' });
  await press(discard.getByRole('button', { name: 'Undo', exact: true }));
  await name.waitFor();
  assert.equal(await name.inputValue(), 'Coastal birds');
  assert.equal(await dialog.getByLabel('Keeps', { exact: true }).inputValue(), 'Keep the bird counts');
  assert.equal(await dialog.getByRole('radio', { name: /Learns a subject/ }).isDisabled(), true);
  assert.equal(createCommands().length, 0);
  await press(dialog.getByRole('button', { name: 'Create wiki', exact: true }));
  await banner('Watersheds').waitFor();
  assert.deepEqual(createCommands()[0].args.from_suggestion, { wiki_id: managed.wiki, suggestion_id: firstFact.suggestion_id });
  const created = page.locator('.kept-dossier-toast').filter({ hasText: 'Created “Coastal birds”' });
  await press(created.getByRole('button', { name: 'Open', exact: true }));
  await openProposed(2);
  const transferred = queue.getByRole('checkbox', { name: /^Select The (first|next) survey/ });
  await transferred.nth(1).waitFor();
  assert.equal(await transferred.count(), 2);
  for (const checkbox of await transferred.all()) assert.equal(await checkbox.isChecked(), false);

  await openKnowledge(managed.topic_id);
  await openWiki('Household records');
  await openProposed();
  await banner('Watersheds').waitFor();
  const lost = Promise.withResolvers();
  const loseCreateReceipt = async route => {
    if (route.request().postDataJSON().kind !== 'wiki.create') return route.fallback();
    try {
      const headers = await route.request().allHeaders();
      delete headers['content-length'];
      const response = await fetch(route.request().url(), {
        method: 'POST', headers, body: route.request().postData(), signal: AbortSignal.timeout(8000),
      });
      assert.equal((await response.json()).status, 'committed');
      await route.abort();
      lost.resolve();
    } catch (error) {
      lost.reject(error);
      await route.abort();
    }
  };
  await page.route('**/api/command', loseCreateReceipt);
  try {
    await press(start);
    await press(dialog.getByRole('button', { name: 'Create wiki', exact: true }));
    await bounded(lost.promise, 'the deliberately lost Create receipt');
  } finally {
    await page.unroute('**/api/command', loseCreateReceipt);
  }
  await dialog.getByRole('button', { name: 'Try Create again', exact: true }).waitFor();
  assert.equal((await reading()).items.some(item => item.name === 'Watersheds'), false);
  await openKnowledge(managed.topic_id);
  await press(page.getByRole('button', { name: /New wiki…/ }));
  assert.equal(await name.inputValue(), 'Watersheds');
  await press(dialog.getByRole('button', { name: 'Try Create again', exact: true }));
  await revealContents();
  await proposed(1).waitFor();
  assert.equal(createCommands().length, 3);
  assert.deepEqual(createCommands()[1], createCommands()[2], 'Reload recovered the exact original operation');

  await openKnowledge(shared.topic_id);
  await openWiki('Shared survey');
  await openProposed();
  await banner('Travel archive').waitFor();
  const { wiki } = await read('knowledge_wiki_contents', shared.wiki);
  assert.ok(wiki.keeper_name);
  await queue.getByText('Facts ' + wiki.keeper_name + ' found', { exact: false }).waitFor();
  assert.equal(await start.count(), 0);
  await press(later);
  await suggestions.waitFor({ state: 'hidden' });
  assert.equal((await read('knowledge_wiki_suggestions', shared.wiki)).count, 0);
  assert.deepEqual(pageErrors, []);
} catch (error) {
  await page?.screenshot({ path: join(output, 'failure.png'), timeout: 3000 }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  fixture.kill();
  await exit;
  await writeFile(join(output, 'report.json'), JSON.stringify({ engine, width, reads, commands, pageErrors, navigationReadCancellations, errors: errors() }, null, 2));
}
