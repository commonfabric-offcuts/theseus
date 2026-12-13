import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';
import { Api } from '../web/api.mjs';

const engines = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const out = process.argv[2];
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), cases: [], faults: [] };
const provenance = 'web/app.mjs:120';
const originWorkspace = 'w-959-good-life';
const originTopic = 't-959-notes';

try {
  const { origin, token, instance_id } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const readerActor = 'fixture-new-person';
  await control({ method: 'people_directory_register_398' });
  const { origin: readerOrigin } = await control({ method: 'second_reader', actor_id: readerActor, workspace_id: 'w1' });
  const setSourceAccess = async present => {
    const { workspace } = await api.view('workspace', { workspace_id: originWorkspace });
    const result = await api.command({ v: 1, instance_id, operation_id: 'source-access-959-' + workspace.version,
      kind: 'workspace.member_set', target: { workspace_id: originWorkspace },
      expected: { workspace_revision: workspace.version, authority: { authority_id, authority_epoch } },
      args: { actor_id: readerActor, present } });
    assert.equal(result.status, 'committed', JSON.stringify(result));
  };
  const created = await api.command({ v: 1, instance_id, operation_id: 'create-source-959', kind: 'workspace.create',
    target: {}, expected: { authority: { authority_id, authority_epoch } },
    args: { id: originWorkspace, title: 'Good life', team: [] } });
  assert.equal(created.status, 'committed');
  await control({ method: 'navigation_topics', topics: [{ id: originTopic, workspace_id: originWorkspace, title: 'Source fact' }] });

  for (const [engine, width, subject] of [['chromium', 1280, 'Otterwatch'], ['webkit', 390, 'Heronwatch']]) {
    const phone = width < 761;
    const browser = await engines[engine].launch(phone ? {} : { executablePath: process.env.AIM_CHROME });
    try {
      const context = await browser.newContext({ viewport: { width, height: 844 }, colorScheme: 'dark', isMobile: phone, hasTouch: phone });
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      const readNames = [], writes = [], pageErrors = [], leavingReadCancellations = [];
      let leaving = false;
      page.on('pageerror', error => {
        const first = error.stack?.split('\n')[0];
        if (engine === 'webkit' && leaving && first === `Fetch API cannot load ${origin}/api/view due to access control checks.`) {
          leavingReadCancellations.push(first);
        } else {
          pageErrors.push(error.message);
          report.faults.push({ message: error.message, stack: error.stack });
        }
      });
      page.on('request', request => {
        if (request.url().endsWith('/api/view')) readNames.push(request.postDataJSON().name);
        if (request.url().endsWith('/api/command')) writes.push(request.postDataJSON());
      });
      const tab = page.getByRole('tab', { name: /^Knowledge/ });
      const visit = async url => {
        leaving = true;
        try {
          await page.goto(url, { waitUntil: 'domcontentloaded' });
          await page.locator('body[data-ready=true]').waitFor();
        } finally {
          leaving = false;
        }
      };
      const words = subject + ' shelter under the footbridge.';
      const row = page.locator('.knowledge-row').filter({ has: page.getByRole('button', { name: words, exact: true }) });
      const dot = row.getByRole('button', { name: 'Actions for ' + words, exact: true });
      const menu = page.getByRole('menu', { name: 'Fact actions' });
      const card = page.getByRole('complementary', { name: 'Fact card' });
      const tap = locator => phone ? locator.tap() : locator.click();

      await visit(origin + '/?topic=' + originTopic);
      assert.equal(readNames.filter(name => /^knowledge/.test(name)).length, 0);
      await tap(tab);
      await tap(page.getByRole('button', { name: /Add a fact/ }));
      const editor = page.getByRole('dialog', { name: 'Add a fact' });
      await editor.getByRole('textbox', { name: 'Subject' }).fill(subject);
      await editor.getByRole('textbox', { name: 'Fact', exact: true }).fill(words);
      await editor.getByLabel('Source type').selectOption('path');
      const path = editor.getByRole('textbox', { name: 'File path with line number' });
      await path.fill('web/app.mjs:0');
      await tap(editor.getByRole('button', { name: 'Add fact', exact: true }));
      await editor.getByText('Enter a file path and positive line number as path:line.').waitFor();
      await path.fill(provenance);
      await tap(editor.getByRole('button', { name: 'Use path' }));
      await tap(editor.getByRole('button', { name: 'Add fact', exact: true }));
      const pathChip = row.locator('.knowledge-source').getByText(provenance, { exact: true });
      await pathChip.waitFor();
      let font = '';
      for (let attempt = 0; attempt < 20 && !font; attempt++) {
        font = await page.evaluate(value => {
          const chip = [...document.querySelectorAll('.knowledge-fact-meta .knowledge-source')]
            .find(node => node.textContent === value);
          return chip ? getComputedStyle(chip).fontFamily : '';
        }, provenance);
        if (!font) await delay(50);
      }
      assert.match(font, /monospace/);

      await dot.focus();
      await dot.press('Enter');
      await menu.getByRole('menuitem', { name: 'Pin', exact: true }).waitFor();
      await page.keyboard.press('End');
      assert.equal(await page.locator(':focus').textContent(), 'Link into…');
      await page.keyboard.press('Enter');
      const link = page.getByRole('dialog', { name: 'Link fact into an outcome' });
      await link.getByRole('combobox').selectOption('w1');
      await tap(link.getByRole('button', { name: 'Link fact' }));
      await link.waitFor({ state: 'hidden' });
      await card.getByRole('button', { name: 'Close', exact: true }).waitFor();
      const linkWrite = writes.find(write => write.kind === 'knowledge.link');
      assert.equal(linkWrite.args.target_id, 'w1');

      const readsBefore = readNames.filter(name => /^knowledge/.test(name)).length;
      await visit(origin + '/?topic=t1');
      assert.equal(readNames.filter(name => /^knowledge/.test(name)).length, readsBefore);
      await tap(tab);
      await row.getByText('↗ from Good life').waitFor();
      await page.screenshot({ path: join(out, engine + '-linked-row.png') });
      await tap(row.getByRole('button', { name: words, exact: true }));
      await card.getByText('Everyone on Good life, including its agents').waitFor();
      await card.getByText(provenance, { exact: true }).waitFor();
      const chip = card.locator('.knowledge-card-meta .knowledge-outcome');
      assert.equal(await chip.evaluate(node => getComputedStyle(node).borderTopStyle), 'solid');
      const listBox = await page.locator('#knowledge-groups').boundingBox();
      const cardBox = await card.boundingBox();
      assert.ok(phone ? cardBox.y >= listBox.y + listBox.height : cardBox.x >= listBox.x + listBox.width,
        'Fact card follows the list on a phone and sits beside it on desktop');
      await card.getByRole('button', { name: 'Correct…', exact: true }).waitFor();
      await page.screenshot({ path: join(out, engine + '-linked-card.png') });
      await tap(card.getByRole('button', { name: 'Close', exact: true }));
      await tap(page.getByRole('tab', { name: 'Feed' }));

      await tap(page.locator('#new-message'));
      const pencil = page.locator('#new-message-sheet');
      await tap(pencil.getByRole('tab', { name: 'Search' }));
      const scope = pencil.getByRole('group', { name: 'Search scope' });
      await tap(scope.getByRole('button', { name: 'Isolated wiring', exact: true }));
      await pencil.getByRole('combobox').fill(subject);
      const hit = pencil.getByRole('option').filter({ hasText: words });
      await hit.getByText('↗ from Good life').waitFor();
      await tap(hit);
      await card.getByText('Everyone on Good life, including its agents').waitFor();
      await card.getByText(provenance, { exact: true }).waitFor();
      if (phone) await page.screenshot({ path: join(out, engine + '-linked-search.png') });
      if (!phone) {
        for (const height of [844, 440]) {
          await page.setViewportSize({ width, height });
          let layout;
          for (let attempt = 0; attempt < 100; attempt++) {
            layout = await page.evaluate(expectedHeight => {
              const frame = document.getElementById('new-message-sheet').getBoundingClientRect();
              const footer = document.querySelector('#pencil-fact-card .knowledge-card-actions').getBoundingClientRect();
              const content = document.querySelector('#pencil-fact-card .knowledge-card-content');
              return { fits: innerHeight === expectedHeight && frame.top >= 0 && footer.top >= frame.top &&
                  footer.bottom <= Math.min(frame.bottom, innerHeight) - 2,
                viewportHeight: innerHeight, bodyHeight: content.clientHeight, contentHeight: content.scrollHeight,
                bounds: Object.fromEntries(['#new-message-sheet', '#inline-composer', '.pencil-search', '.pencil-search-layout',
                  '.pencil-search-detail', '#pencil-fact-card', '#pencil-fact-card .knowledge-card-actions'].map(selector => {
                    const node = document.querySelector(selector);
                    const { top, bottom, height } = node.getBoundingClientRect();
                    return [selector, { top, bottom, height, rows: getComputedStyle(node).gridTemplateRows }];
                })) };
            }, height);
            if (layout.fits && layout.bodyHeight > 0 && (height !== 440 || layout.contentHeight > layout.bodyHeight)) break;
            await delay(100);
          }
          assert.ok(layout.fits && layout.bodyHeight > 0, JSON.stringify(layout));
          if (height === 440) assert.ok(layout.contentHeight > layout.bodyHeight, JSON.stringify(layout));
          const image = height === 440 ? 'chromium-scoped-actions-440.png' : 'chromium-linked-search.png';
          await page.screenshot({ path: join(out, image) });
        }
        await page.setViewportSize({ width, height: 844 });
      }
      const factId = linkWrite.target.fact_id;
      const holdFactRead = async (open, change, observed) => {
        let announceHeld, releaseHeld, finishHeld, heldOnce = false, rereads = 0;
        const held = new Promise(resolve => { announceHeld = resolve; });
        const release = new Promise(resolve => { releaseHeld = resolve; });
        const handled = new Promise(resolve => { finishHeld = resolve; });
        const holdFirstFact = async route => {
          const { name, args } = route.request().postDataJSON();
          if (name === 'knowledge_fact' && args.fact_id === factId) {
            if (heldOnce) {
              rereads++;
            } else {
              heldOnce = true;
              announceHeld();
              await release;
              try {
                await route.continue();
              } finally {
                finishHeld();
              }
              return;
            }
          }
          await route.continue();
        };
        await page.route('**/api/view', holdFirstFact);
        try {
          await open();
          await Promise.race([held, delay(15000, null, { ref: false }).then(() => {
            throw Error('The card did not request its fact');
          })]);
          const refresh = page.waitForResponse(response => {
            const request = response.request();
            if (!request.url().endsWith('/api/view')) return false;
            const { name, args } = request.postDataJSON();
            return name === 'search' && args.kinds.length === 1 && args.kinds[0] === 'knowledge';
          });
          await change();
          await refresh;
          await observed?.();
          await delay(250);
          assert.equal(rereads, 0, 'The live refresh must not replace an unvalidated open request');
          assert.equal(await card.getByText(words, { exact: true }).count(), 0);
        } finally {
          releaseHeld();
          if (heldOnce) await handled;
          await page.unroute('**/api/view', holdFirstFact);
        }
      };
      const changeFact = async (kind, args, operation_id) => {
        const { fact } = await api.view('knowledge_fact', { fact_id: factId });
        const receipt = await api.command({ v: 1, instance_id, operation_id, kind, target: { fact_id: factId }, args,
          expected: { fact_revision: fact.fact_revision, authority: { authority_id, authority_epoch } } });
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      };
      if (!phone) {
        await card.getByRole('button', { name: 'Close', exact: true }).click();
        await holdFactRead(() => hit.click(),
          () => changeFact('knowledge.pin', { pinned: true }, 'pin-over-stale-search-959'));
        await card.getByText('This fact changed after the search. Choose a current result.').waitFor();
        await hit.click();
        await card.getByRole('button', { name: 'Unpin', exact: true }).waitFor();
        report.staleSelection = 'Held an initial fact read across a remote pin and live Search refresh; newer revision stayed closed';
        const openDestination = async () => {
          const readerPage = await context.newPage();
          await readerPage.goto(readerOrigin + '/?topic=t1');
          await readerPage.locator('body[data-ready=true]').waitFor();
          return readerPage;
        };
        const search = async readerPage => {
          await readerPage.locator('#new-message').click();
          const panel = readerPage.locator('#new-message-sheet');
          await panel.getByRole('tab', { name: 'Search' }).click();
          await panel.getByRole('button', { name: 'Isolated wiring', exact: true }).click();
          await panel.getByRole('combobox').fill(subject);
          return panel;
        };
        const tabPage = await openDestination();
        await tabPage.getByRole('tab', { name: /^Knowledge/ }).click();
        await tabPage.locator('.knowledge-status').getByText('No facts in this topic yet.').waitFor();
        const searchPage = await openDestination();
        const searchPanel = await search(searchPage);
        await searchPanel.getByText('Nothing in Isolated wiring matches "' + subject + '".').waitFor();
        await setSourceAccess(true);
        const tabHit = tabPage.getByRole('button', { name: words, exact: true });
        const searchHit = searchPanel.getByRole('option').filter({ hasText: words });
        await tabHit.click();
        await searchHit.click();
        for (const readerPage of [tabPage, searchPage]) {
          await readerPage.getByRole('button', { name: 'Correct…', exact: true }).click();
          const correct = readerPage.getByRole('dialog', { name: 'Correct fact' });
          assert.equal(await correct.getByRole('textbox', { name: 'Fact', exact: true }).inputValue(), words);
        }
        await setSourceAccess(false);
        await tabHit.waitFor({ state: 'hidden' });
        await searchHit.waitFor({ state: 'hidden' });
        for (const readerPage of [tabPage, searchPage]) {
          await readerPage.getByRole('dialog', { name: 'Correct fact' }).waitFor({ state: 'detached' });
          assert.equal(await readerPage.getByText(words, { exact: true }).count(), 0);
        }
        await searchPage.close();
        report.sourceAccess = 'Verified destination-only reader, grant, and revoke with both editors open';

        await setSourceAccess(true);
        await tabHit.waitFor();
        let captureResponse, releaseResponse, finishResponse, captured = false;
        const snapshot = new Promise(resolve => { captureResponse = resolve; });
        const releaseSnapshot = new Promise(resolve => { releaseResponse = resolve; });
        const responseHandled = new Promise(resolve => { finishResponse = resolve; });
        const isFactRead = request => {
          if (!request.url().endsWith('/api/view')) return false;
          const { name, args } = request.postDataJSON();
          return name === 'knowledge_fact' && args.fact_id === factId;
        };
        const holdSnapshot = async route => {
          if (!isFactRead(route.request()) || captured) return route.continue();
          captured = true;
          try {
            const response = await route.fetch();
            captureResponse(await response.json());
            await releaseSnapshot;
            await route.fulfill({ response });
          } finally {
            finishResponse();
          }
        };
        const tabCard = tabPage.getByRole('complementary', { name: 'Fact card' });
        const refusal = tabCard.getByText('No permission for this workspace', { exact: true });
        await tabPage.route('**/api/view', holdSnapshot);
        try {
          await tabHit.click();
          const oldAnswer = await Promise.race([snapshot, delay(15000, null, { ref: false }).then(() => {
            throw Error('The authorized fact response was not captured');
          })]);
          assert.equal(oldAnswer.fact?.words, words);
          await setSourceAccess(false);
          await tabHit.waitFor({ state: 'hidden' });
          await refusal.waitFor();
          const delivery = tabPage.waitForResponse(response => isFactRead(response.request()) && response.ok());
          releaseResponse();
          await (await delivery).finished();
          await delay(250);
          assert.equal(await tabCard.getByText(words, { exact: true }).count(), 0,
            'An authorized response arriving after a denied refresh must not repaint the fact');
          assert.ok(await refusal.isVisible());
          report.delayedRevocation = 'Released the old authorized response after the refused refresh, and the refusal stayed visible';
        } finally {
          releaseResponse();
          if (captured) await responseHandled;
          await tabPage.unroute('**/api/view', holdSnapshot);
          await tabPage.close();
        }
      }
      if (phone) {
        page.once('dialog', dialog => dialog.accept());
        await tap(card.getByRole('button', { name: 'Retire', exact: true }));
        const retire = writes.find(write => write.kind === 'knowledge.retire');
        assert.equal(retire.target.fact_id, factId);
      } else {
        await holdFactRead(() => card.getByRole('button', { name: 'Unpin', exact: true }).click(),
          () => changeFact('knowledge.retire', {}, 'retire-linked-959'), () => hit.waitFor({ state: 'hidden' }));
        report.retiredOnReopen = 'A remote retirement closed the fact during the held read after Unpin';
      }
      await hit.waitFor({ state: 'hidden' });
      await card.waitFor({ state: 'hidden' });
      await visit(origin + '/?topic=t1');
      await tap(tab);
      await page.locator('.knowledge-status').getByText('No facts in this topic yet.').waitFor();
      assert.equal(await row.count(), 0);
      if (!phone) {
        const matchesAdded = [];
        const addMatch = async index => {
          const receipt = await api.command({ v: 1, instance_id, operation_id: 'add-page-match-959-' + index,
            kind: 'knowledge.add', target: { topic_id: 't1' }, expected: { authority: { authority_id, authority_epoch } },
            args: { subject: 'Bridgewatch', words: 'Bridgewatch observation ' + index, sources: [{ kind: 'path', ref: provenance }] } });
          assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
          matchesAdded.push(receipt.result);
        };
        for (let index = 1; index <= 36; index++) await addMatch(index);
        await tap(page.getByRole('tab', { name: 'Feed' }));
        await tap(page.locator('#new-message'));
        await tap(pencil.getByRole('tab', { name: 'Search' }));
        await tap(pencil.getByRole('button', { name: 'Isolated wiring', exact: true }));
        await pencil.getByRole('combobox').fill('Bridgewatch');
        await pencil.getByRole('option', { name: 'Show all 36', exact: true }).waitFor();
        await addMatch(37);
        await tap(pencil.getByRole('option', { name: 'Show all 37', exact: true }));
        const matches = count => pencil.getByRole('group', { name: 'Knowledge ' + count, exact: true })
          .getByRole('option').filter({ hasText: 'Bridgewatch observation' });
        await matches(37).nth(34).waitFor();
        await addMatch(38);
        await matches(38).nth(34).waitFor();
        assert.equal(await matches(38).count(), 35);
        report.refreshedContinuation = 'Opened a refreshed Knowledge continuation and kept all 35 visible hits after another addition';
        for (const { fact_id, fact_revision } of matchesAdded) {
          const receipt = await api.command({ v: 1, instance_id, operation_id: 'cleanup-page-match-959-' + fact_id,
            kind: 'knowledge.retire', target: { fact_id }, expected: { fact_revision, authority: { authority_id, authority_epoch } }, args: {} });
          assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
        }
      }
      assert.deepEqual(pageErrors, []);
      report.cases.push({ engine, width, writes: writes.filter(write => write.kind.startsWith('knowledge.')),
        leavingReadCancellations, linked_fact_id: factId, retireFromOtherSession: !phone });
      await context.close();
    } catch (error) {
      const page = browser.contexts()[0]?.pages()[0];
      if (page) await page.screenshot({ path: join(out, engine + '-failure.png') }).catch(() => {});
      throw error;
    } finally {
      await browser.close();
    }
  }
} catch (error) {
  report.failure = error.stack;
  throw error;
} finally {
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
