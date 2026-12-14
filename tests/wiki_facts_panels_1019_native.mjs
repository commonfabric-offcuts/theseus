import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-panels-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const footerViews = new Set(['knowledge_page_dossiers', 'knowledge_page_linked_from', 'knowledge_page_mentions_in']);
const report = {};
let browser, page;
try {
  const { origin } = await control({ method: 'ready' });
  const seeded = await control({ method: 'wiki_panels_setup', integrations: true });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const phone = engine === 'webkit';
  for (const look of phone ? ['paper'] : ['black', 'paper']) {
    page = await browser.newPage({
      viewport: { width: phone ? 390 : 1280, height: 900 },
      hasTouch: phone, isMobile: phone, colorScheme: look === 'black' ? 'dark' : 'light',
    });
    page.setDefaultTimeout(12000);
    await page.addInitScript(mode => localStorage.setItem('theseus-look', mode), look);
    const reads = [], modules = [], pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (path === '/api/view') reads.push(request.postDataJSON());
      if (path.endsWith('.mjs')) modules.push(path);
    });
    const press = locator => phone ? locator.tap() : locator.click();
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    assert.ok(!reads.some(call => call.name.startsWith('knowledge_')));
    assert.ok(!modules.some(path => /wiki-(page-(frame|footer)|section-facts)/.test(path)));

    await press(page.getByRole('tab', { name: /^Knowledge/ }));
    await press(page.getByRole('button', { name: 'Harbor records', exact: true }));
    const frame = page.locator('.wiki-page-frame');
    await frame.getByRole('complementary', { name: 'Wiki Contents' }).waitFor();
    assert.ok(!reads.some(call => footerViews.has(call.name)));
    const about = frame.getByRole('region', { name: 'About pinned facts' });
    const prose = frame.locator('.wiki-section-prose');
    const footer = frame.locator('.wiki-page-footer');
    const dossiers = footer.getByText('Work on this (1 dossier ↗)', { exact: true });
    const firstSentence = prose.getByRole('button', { name: 'Spare fuel is stored inland.', exact: true });
    const isAboutPins = request => {
      if (new URL(request.url()).pathname !== '/api/view') return false;
      const { name, args } = request.postDataJSON();
      return name === 'knowledge_page' && args.page_id === seeded.page && args.pinned === true && args.section === 'About';
    };
    let releaseFirstPins;
    const heldFirstPins = new Promise(resolve => { releaseFirstPins = resolve; });
    const deferFirstPins = async route => {
      if (!isAboutPins(route.request())) return route.continue();
      const response = await route.fetch();
      await heldFirstPins;
      return route.fulfill({ response });
    };
    await page.route('**/api/view', deferFirstPins);
    try {
      await press(frame.getByRole('button', { name: /^Main Harbor/ }));
      await firstSentence.scrollIntoViewIfNeeded();
      const point = await firstSentence.evaluate(node => {
        for (const rect of node.getClientRects()) {
          const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
          if (node.contains(document.elementFromPoint(x, y))) return { x, y };
        }
        return null;
      });
      assert.ok(point);
      await page.mouse.move(point.x, point.y);
      await page.mouse.down();
      try {
        const firstPins = page.waitForResponse(response => isAboutPins(response.request()));
        releaseFirstPins();
        await (await firstPins).finished();
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.equal(await about.isVisible(), false, 'the first pins response waits for the held sentence');
        assert.equal(await firstSentence.evaluate((node, at) => node.contains(document.elementFromPoint(at.x, at.y)), point),
          true, 'the first pins response cannot move a held prose sentence');
      } finally {
        await page.mouse.up();
      }
      const openedFact = frame.getByRole('dialog', { name: 'Fact card' });
      await openedFact.getByText('Spare fuel is stored inland.', { exact: true }).waitFor();
      await openedFact.getByRole('button', { name: 'Close', exact: true }).click();
      await openedFact.waitFor({ state: 'hidden' });
    } finally {
      releaseFirstPins();
      await page.unroute('**/api/view', deferFirstPins);
    }
    await about.getByRole('button', { name: 'Every hour', exact: true }).waitFor();
    assert.equal(await about.locator('.wiki-pinned-row').count(), 1);
    assert.equal(await about.locator('.wiki-pin-mark').count(), 1);
    await firstSentence.waitFor();
    assert.equal(await prose.getByText('Harbor ferries cross every hour.', { exact: true }).count(), 0, 'a pinned fact shows only in the panel');
    await dossiers.waitFor();
    assert.deepEqual(reads.filter(call => footerViews.has(call.name)).map(call => call.name), ['knowledge_page_dossiers']);
    report[look] = await about.evaluate(panel => {
      const row = panel.querySelector('.wiki-pinned-row');
      const outer = getComputedStyle(panel), inner = getComputedStyle(row);
      return { radius: outer.borderRadius, padding: outer.paddingInlineStart, gap: inner.columnGap,
        layout: inner.display, background: outer.backgroundColor, surface: getComputedStyle(panel.closest('.wiki-page-frame')).backgroundColor };
    });
    if (phone) await about.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(output, look + '-read.png'), animations: 'disabled' });

    await press(about.getByRole('button', { name: 'All fields ›' }));
    await about.waitFor({ state: 'hidden' });
    const fields = frame.locator('.wiki-section-fields');
    await fields.getByRole('button', { name: 'Every hour', exact: true }).waitFor();
    await fields.getByRole('button', { name: 'Inland', exact: true }).waitFor();
    assert.equal(await fields.locator('.wiki-field-row').count(), 2);
    await press(frame.getByRole('tab', { name: 'Safety', exact: true }));
    await fields.getByRole('button', { name: 'Weekdays', exact: true }).waitFor();
    assert.equal(await fields.getByRole('button', { name: 'Every hour', exact: true }).count(), 0);
    await press(frame.getByRole('button', { name: 'Read', exact: true }));
    const safety = frame.getByRole('region', { name: 'Safety pinned facts' });
    await safety.getByRole('button', { name: 'Weekdays', exact: true }).waitFor();
    await prose.getByRole('button', { name: 'Who issues the storm warnings?', exact: true }).waitFor();
    await prose.getByText('Not known yet', { exact: true }).waitFor();
    await prose.getByRole('button', { name: 'Answer', exact: true }).waitFor();
    await prose.getByRole('button', { name: 'Ask ' + seeded.keeper_name, exact: true }).waitFor();
    assert.equal(await safety.locator('.wiki-pinned-row').count(), 1);
    await press(prose.getByRole('button', { name: 'Answer', exact: true }));
    const answer = 'The harbor master.';
    await prose.getByRole('textbox', { name: 'Answer value' }).fill(answer);
    await press(frame.getByRole('button', { name: 'Fields', exact: true }));
    assert.equal(await fields.getByRole('textbox', { name: 'Answer value' }).inputValue(), answer);
    await press(fields.getByRole('button', { name: 'Cancel', exact: true }));
    await fields.getByRole('button', { name: 'Ask ' + seeded.keeper_name, exact: true }).waitFor();
    await press(frame.getByRole('button', { name: 'Read', exact: true }));

    await press(footer.getByText('Linked from', { exact: true }));
    const more = footer.getByRole('button', { name: 'More linked facts', exact: true });
    await more.waitFor();
    assert.equal(await footer.getByRole('listitem').count(), 12);
    const linksContinuation = request => {
      if (new URL(request.url()).pathname !== '/api/view') return false;
      const input = request.postDataJSON();
      return input.name === 'knowledge_page_linked_from' && input.args.cursor != null;
    };
    let releaseMore;
    const delayMore = new Promise(resolve => { releaseMore = resolve; });
    let heldMore;
    const holdMore = async route => {
      if (heldMore || !linksContinuation(route.request())) return route.continue();
      heldMore = delayMore.then(() => route.continue()).catch(error => {
        if (!/Route is already handled/.test(error.message)) throw error;
      });
      return heldMore;
    };
    await page.route('**/api/view', holdMore);
    try {
      const moreReading = page.waitForRequest(linksContinuation);
      await press(more);
      await moreReading;
      const resumed = page.waitForResponse(response => linksContinuation(response.request()));
      const changed = await control({ method: 'wiki_panels_unrelated_fact', other: seeded.other,
        operation_id: 'interrupt-more-panels-' + engine + '-' + look });
      assert.equal(changed.status, 'committed', JSON.stringify(changed));
      await resumed;
      await footer.getByRole('listitem').nth(12).waitFor();
    } finally {
      releaseMore();
      await heldMore;
      await page.unroute('**/api/view', holdMore);
    }
    await footer.getByRole('listitem').nth(12).waitFor();
    await more.waitFor({ state: 'detached' });
    const linkedFact = footer.getByRole('button', { name: 'The pier lantern flashes twice.', exact: true });
    await linkedFact.waitFor();
    assert.equal(await footer.getByRole('listitem').count(), 13);
    await footer.getByText('Outer Pier', { exact: true }).waitFor();
    const pinned = safety.getByRole('button', { name: 'Weekdays', exact: true });
    await pinned.focus();
    await pinned.evaluate(button => { window.reviewedPin = button; });
    await linkedFact.evaluate(button => { window.reviewedLink = button; });
    const refreshedLinks = page.waitForResponse(response => linksContinuation(response.request()));
    const refreshedSafetyPins = page.waitForResponse(response => {
      if (new URL(response.url()).pathname !== '/api/view') return false;
      const input = response.request().postDataJSON();
      return input.name === 'knowledge_page' && input.args.pinned === true && input.args.section === 'Safety';
    });
    const changed = await control({ method: 'wiki_panels_unrelated_fact', other: seeded.other,
      operation_id: 'unrelated-panels-refresh-' + engine + '-' + look });
    assert.equal(changed.status, 'committed', JSON.stringify(changed));
    await Promise.all([refreshedLinks, refreshedSafetyPins].map(async read => (await read).finished()));
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await pinned.evaluate(button => button === window.reviewedPin && button === document.activeElement), true);
    assert.equal(await linkedFact.evaluate(button => button === window.reviewedLink), true);
    assert.equal(await footer.getByRole('listitem').count(), 13);

    await press(footer.getByText('Mentioned in', { exact: true }));
    const mention = footer.getByRole('link', { name: 'Notebook harbor survey', exact: true });
    const mentionURL = new URL(await mention.getAttribute('href'), origin);
    assert.equal(mentionURL.searchParams.get('page'), seeded.note);
    assert.equal(mentionURL.searchParams.get('revision'), '1');
    assert.equal(mentionURL.searchParams.get('workspace'), 'w1');
    const logMention = footer.getByRole('link', { name: 'Harbor log excerpt', exact: true });
    const logURL = new URL(await logMention.getAttribute('href'), origin);
    assert.equal(logURL.searchParams.get('page'), seeded.log_note);
    assert.equal(logURL.searchParams.get('topic'), seeded.log);
    assert.equal(logURL.searchParams.get('revision'), '1');
    await press(dossiers);
    const dossier = footer.getByRole('link', { name: 'Read here', exact: true });
    assert.equal(new URL(await dossier.getAttribute('href'), origin).searchParams.get('message'), seeded.message);
    assert.equal(await footer.getByRole('link', { name: 'Read here', exact: true }).count(), 1);
    await page.screenshot({ path: join(output, look + '-footer.png'), animations: 'disabled' });

    await press(linkedFact);
    const card = frame.getByRole('dialog', { name: 'Fact card' });
    await card.getByText('The pier lantern flashes twice.', { exact: true }).waitFor();
    await press(card.getByRole('button', { name: 'Close', exact: true }));
    await press(frame.getByRole('button', { name: /^Outer Pier/ }));
    await frame.getByRole('heading', { name: 'Outer Pier', exact: true }).waitFor();
    await about.getByRole('button', { name: 'Two flashes', exact: true }).waitFor();
    const olderField = frame.locator('.wiki-section-fields').getByText('Two flashes', { exact: true });
    assert.equal(await olderField.count(), 0);
    const sentences = frame.locator('.wiki-prose-sentence');
    await sentences.nth(1).waitFor();
    assert.equal(await frame.locator('.wiki-prose-paragraph').count(), 1, 'sentences read as one paragraph');
    await sentences.first().focus();
    await page.keyboard.press('Tab'); // Return belongs to a control reached by keyboard.
    await page.keyboard.press('Enter');
    await frame.getByRole('dialog', { name: 'Fact card' }).getByRole('button', { name: 'Close', exact: true }).click();
    await press(frame.getByRole('button', { name: 'More facts', exact: true }));
    await olderField.waitFor({ state: 'attached' });
    assert.equal(await frame.locator('.wiki-section-prose').getByText('The pier lantern flashes twice.').count(), 0);
    assert.equal(await about.locator('.wiki-pinned-row').count(), 1);
    const pagedPin = about.getByRole('button', { name: 'Two flashes', exact: true });
    await pagedPin.focus();
    await pagedPin.evaluate(button => { window.reviewedPin = button; });
    const refreshedPins = page.waitForResponse(response => {
      if (new URL(response.url()).pathname !== '/api/view') return false;
      const input = response.request().postDataJSON();
      return input.name === 'knowledge_page' && input.args.pinned === true;
    });
    const changedAfterPage = await control({ method: 'wiki_panels_unrelated_fact', other: seeded.page,
      operation_id: 'after-paging-panels-refresh-' + engine + '-' + look });
    assert.equal(changedAfterPage.status, 'committed', JSON.stringify(changedAfterPage));
    await (await refreshedPins).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await pagedPin.evaluate(button => button === window.reviewedPin && button === document.activeElement), true);
    assert.equal(await frame.locator('.wiki-page-footer').getByText('Notebook harbor survey', { exact: true }).count(), 0);
    await frame.locator('.wiki-page-footer').getByText('Work on this (0 dossiers ↗)', { exact: true }).waitFor();
    if (look === 'black') {
      let denyPins;
      const denied = new Promise(resolve => { denyPins = resolve; });
      const refusePins = async route => {
        const { name, args } = route.request().postDataJSON();
        if (name !== 'knowledge_page' || args.page_id !== seeded.page || args.pinned !== true) return route.continue();
        await denied;
        await route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN', message: 'No access to this Wiki page.' } } });
      };
      await page.route('**/api/view', refusePins);
      await press(frame.getByRole('button', { name: /^Main Harbor/ }));
      await frame.locator('.wiki-section-prose').getByRole('button', { name: 'Spare fuel is stored inland.', exact: true }).waitFor();
      denyPins();
      await frame.getByText('This page is no longer available.', { exact: true }).waitFor();
      assert.equal(await frame.getByRole('button', { name: 'Spare fuel is stored inland.', exact: true }).count(), 0);
      await page.unroute('**/api/view', refusePins);
    }
    await press(frame.getByRole('button', { name: /^Main Harbor/ }));
    if (look === 'paper') {
      await press(frame.getByRole('tab', { name: 'Operations' }));
      const operations = frame.getByRole('region', { name: 'Operations pinned facts' });
      const factCard = frame.getByRole('dialog', { name: 'Fact card' });
      const closeCard = factCard.getByRole('button', { name: 'Close', exact: true });
      const pressThrough = async (target, place, words) => {
        await target.scrollIntoViewIfNeeded();
        const original = await target.elementHandle();
        const point = await target.evaluate(node => {
          for (const rect of node.getClientRects()) {
            const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
            if (node.contains(document.elementFromPoint(x, y))) return { x, y };
          }
          return null;
        });
        assert.ok(point, 'the held pointer must start on an actual fragment of ' + place);
        const completed = page.waitForResponse(async response => {
          if (new URL(response.url()).pathname !== '/api/view') return false;
          const { name, args } = response.request().postDataJSON();
          const viewMatches = place === 'footer' ? name === 'knowledge_page_linked_from'
            : name === 'knowledge_page' && args.section === 'Operations' && args.pinned !== true;
          if (!viewMatches) return false;
          return (await response.json().catch(() => ({}))).items?.some(item => item.words === words);
        });
        void completed.catch(() => {});
        await page.mouse.move(point.x, point.y);
        await page.mouse.down();
        try {
          const result = await control({ method: 'wiki_panels_neighbor', key: engine + '-' + place,
            place, words, page: seeded.page });
          assert.equal(result.status, 'committed', JSON.stringify(result));
          await completed;
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          assert.equal(await original.evaluate(node => node.isConnected), true, place + ' keeps the held control');
          assert.equal(await original.evaluate((node, at) => node.contains(document.elementFromPoint(at.x, at.y)), point),
            true, place + ' keeps the same target under the pointer');
        } finally {
          await page.mouse.up();
          await original.dispose();
        }
      };
      const radio = operations.getByRole('button', { name: 'Channel four', exact: true });
      await pressThrough(radio, 'pinned', 'A neighboring pin was added.');
      await factCard.getByText('The radio uses channel four.', { exact: true }).waitFor();
      await closeCard.click();
      await factCard.waitFor({ state: 'hidden' });
      await operations.getByRole('button', { name: 'A neighboring pin was added.', exact: true }).waitFor();
      const pinDiscussion = operations.getByRole('button', { name: 'Discuss Radio', exact: true });
      await press(pinDiscussion);
      await frame.getByRole('textbox', { name: 'Reply about Radio…' }).waitFor();
      await press(pinDiscussion);
      await frame.getByRole('textbox', { name: 'Reply about Radio…' }).waitFor({ state: 'hidden' });
      assert.equal(await prose.locator('.wiki-discussion-button:visible').count(), 0, 'the text has no marks until a fact has messages');

      const namedSentence = prose.getByRole('button', { name: 'Lena Grove arrives tomorrow.', exact: true });
      await pressThrough(namedSentence, 'named-sentence', 'A new fact arrived during the named sentence press.');
      await factCard.getByText('Lena Grove arrives tomorrow.', { exact: true }).waitFor();
      await closeCard.click();
      await factCard.waitFor({ state: 'hidden' });
      assert.equal(await namedSentence.evaluate(node => node.ownerDocument.activeElement === node), true);
      await page.keyboard.press('Enter');
      await factCard.getByText('Lena Grove arrives tomorrow.', { exact: true }).waitFor();
      await closeCard.click();
      await factCard.waitFor({ state: 'hidden' });
      await pressThrough(prose.getByRole('button', { name: 'The desk is upstairs.', exact: true }),
        'prose', 'A neighboring sentence joins the paragraph.');
      await factCard.getByText('The desk is upstairs.', { exact: true }).waitFor();
      await closeCard.click();
      await factCard.waitFor({ state: 'hidden' });

      const pinWords = 'A delayed pin sits above the held sentence.';
      let pinWaiting, releasePin;
      const waitingForPin = new Promise(resolve => { pinWaiting = resolve; });
      const heldPin = new Promise(resolve => { releasePin = resolve; });
      const isOperationsPins = request => {
        if (new URL(request.url()).pathname !== '/api/view') return false;
        const { name, args } = request.postDataJSON();
        return name === 'knowledge_page' && args.pinned === true && args.section === 'Operations';
      };
      const interceptPin = async route => {
        if (!isOperationsPins(route.request())) return route.continue();
        const response = await route.fetch();
        if (!(await response.json()).items?.some(item => item.words === pinWords)) return route.fulfill({ response });
        pinWaiting();
        await heldPin;
        await route.fulfill({ response });
      };
      await page.route('**/api/view', interceptPin);
      try {
        const added = await control({ method: 'wiki_panels_neighbor', key: engine + '-delayed-pin',
          place: 'pinned', words: pinWords, page: seeded.page });
        assert.equal(added.status, 'committed', JSON.stringify(added));
        await Promise.race([waitingForPin, page.waitForTimeout(8000).then(() => {
          throw Error('The delayed pin response was not requested.');
        })]);
        const sentence = prose.getByRole('button', { name: 'The desk is upstairs.', exact: true });
        await sentence.scrollIntoViewIfNeeded();
        const point = await sentence.evaluate(node => {
          for (const rect of node.getClientRects()) {
            const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
            if (node.contains(document.elementFromPoint(x, y))) return { x, y };
          }
          return null;
        });
        assert.ok(point);
        await page.mouse.move(point.x, point.y);
        await page.mouse.down();
        try {
          const completed = page.waitForResponse(response => isOperationsPins(response.request()));
          releasePin();
          await (await completed).finished();
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          assert.equal(await sentence.evaluate((node, at) => node.contains(document.elementFromPoint(at.x, at.y)), point),
            true, 'a pin response cannot move a held prose sentence');
        } finally {
          await page.mouse.up();
        }
        await factCard.getByText('The desk is upstairs.', { exact: true }).waitFor();
        await closeCard.click();
        await operations.getByRole('button', { name: pinWords, exact: true }).waitFor();
      } finally {
        releasePin();
        await page.unroute('**/api/view', interceptPin);
      }

      await press(frame.getByRole('button', { name: 'Fields', exact: true }));
      await pressThrough(fields.getByRole('button', { name: 'Upstairs', exact: true }),
        'fields', 'A neighboring field was added.');
      await factCard.getByText('The desk is upstairs.', { exact: true }).waitFor();
      await closeCard.click();
      await factCard.waitFor({ state: 'hidden' });
      const deskRow = fields.locator('.wiki-field-row').filter({ hasText: 'Desk' });
      const deskDiscussion = deskRow.getByRole('button', { name: 'Discuss Desk', exact: true });
      await deskDiscussion.scrollIntoViewIfNeeded();
      const bubble = await deskDiscussion.elementHandle();
      const { x, y, width, height } = await deskDiscussion.boundingBox();
      const countRead = page.waitForResponse(response => {
        if (new URL(response.url()).pathname !== '/api/view') return false;
        return response.request().postDataJSON().name === 'knowledge_page_discussion_counts';
      });
      await page.mouse.move(x + width / 2, y + height / 2);
      await page.mouse.down();
      try {
        const result = await control({ method: 'wiki_panels_reply', key: engine + '-desk-discussion',
          fact: await deskRow.getAttribute('data-fact-row') });
        assert.equal(result.status, 'committed', JSON.stringify(result));
        await countRead;
        assert.equal(await bubble.textContent(), '💬');
      } finally {
        await page.mouse.up();
        await bubble.dispose();
      }
      await frame.getByRole('textbox', { name: 'Reply about Desk…' }).waitFor();
      await deskRow.getByText('The new response leaves the discussion control in place.').waitFor();
      await press(deskDiscussion);
      await frame.getByRole('textbox', { name: 'Reply about Desk…' }).waitFor({ state: 'hidden' });
      await press(frame.getByRole('button', { name: 'Read', exact: true }));

      await press(footer.getByText('Linked from', { exact: true }));
      await press(footer.getByRole('button', { name: 'More linked facts', exact: true }));
      await footer.getByRole('listitem').nth(12).waitFor();
      await pressThrough(footer.getByRole('button', { name: 'Harbor reference 11.', exact: true }),
        'footer', 'A newly linked fact joins the footer.');
      await factCard.getByText('Harbor reference 11.', { exact: true }).waitFor();
      await closeCard.click();
      await factCard.waitFor({ state: 'hidden' });
    }
    await press(footer.getByText('Mentioned in', { exact: true }));
    await press(logMention);
    const reader = page.getByRole('dialog');
    await reader.getByText('Harbor log excerpt', { exact: true }).waitFor();
    await reader.getByText(/Notebook · revision 1/).waitFor();
    assert.deepEqual(pageErrors, []);
    await page.close();
  }
  if (!phone) {
    const { background: black, surface: blackSurface, ...blackLayout } = report.black;
    const { background: paper, surface: paperSurface, ...paperLayout } = report.paper;
    assert.deepEqual(blackLayout, paperLayout);
    assert.notEqual(black, paper);
    assert.notEqual(blackSurface, paperSurface);
  }
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(engine + ': pinned panels, all section fields, question copy and all three footer reads passed.');
} catch (error) {
  console.error(errors());
  await page?.screenshot({ path: join(output, 'failure.png'), timeout: 2000 }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
