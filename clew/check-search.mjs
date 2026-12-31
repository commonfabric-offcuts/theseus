import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { watchPage } from './check-page-errors.mjs';

const [fixture, scratch, pictures] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE } = process.env;
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);
const host = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('check-search.py', import.meta.url)), fixture, scratch],
  { stdio: ['pipe', 'pipe', 'inherit'] });
const ended = once(host, 'exit');
const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();

async function run(browser, data, width) {
  const { origin, own, peer, star, later, other, instance } = data;
  const phone = width === 390, engine = browser.browserType().name();
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, hasTouch: phone, colorScheme: 'dark' });
  page.setDefaultTimeout(8000);
  const viewNames = new Set(['jump_today', 'stars', 'search']);
  const loaded = [], errors = [], sourceReads = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (/\/search\.(?:mjs|css)(?:\?|$)/.test(request.url())) loaded.push(new URL(request.url()).pathname);
    if (!request.url().endsWith('/api/view')) return;
    const view = request.postDataJSON();
    if (viewNames.has(view?.name)) loaded.push(view.name);
    if (view?.name === 'source') sourceReads.push([view.args.source_ref.id, request.headers()['x-aim-read-class']]);
  });
  const dialog = page.getByRole('dialog', { name: 'Search' });
  const input = dialog.getByRole('combobox');
  const trigger = page.locator('#clew-search');
  const result = id => dialog.locator('[data-key="' + id + '"]');
  const shot = async state => {
    if (engine === 'webkit' && pictures) {
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: join(pictures, 'webkit-' + width + '-' + state + '.png') });
    }
  };
  const active = () => dialog.locator('[aria-selected="true"]').getAttribute('data-key');
  const visibleMessage = id => page.locator('#messages [data-id="' + id + '"]:not([hidden])');
  const url = origin + '/clew/?topic=harbor';
  try {
    await page.goto(url);
    await page.locator('.message-card').first().waitFor();
    assert.deepEqual(loaded, [], 'Search had no cold loads or reads');
    const body = page.locator('#inline-writing-body');
    await body.waitFor();
    await body.fill('A draft for the previous thread');
    await body.evaluate(node => { node.focus(); node.setSelectionRange(2, 6); });
    const caret = () => page.evaluate(() => [scrollY, document.activeElement.id, document.activeElement.selectionStart,
      document.activeElement.selectionEnd, document.activeElement.value]);
    const before = await caret();
    if (phone) await trigger.tap();
    else await body.press('Meta+Shift+k');
    await result(own).waitFor();
    assert.equal(await active(), own);
    assert.equal(await input.evaluate(node => node === document.activeElement), true);
    for (const asset of ['search.mjs', 'search.css']) assert(loaded.some(path => path.endsWith(asset)));
    assert.equal(loaded.includes('search'), false);
    if (phone) {
      const bounds = await dialog.boundingBox();
      assert.deepEqual([bounds.x, bounds.y, bounds.width, bounds.height], [0, 0, width, 844]);
      for (const control of [trigger, input, dialog.getByRole('button', { name: 'Close' })]) {
        assert((await control.boundingBox()).height >= 44);
      }
    }
    await shot('opened');
    await dialog.getByRole('button', { name: 'worker', exact: true }).waitFor({ timeout: 8000 });
    await checkPeople(page, dialog, input, engine, width);
    await dialog.getByRole('button', { name: 'worker', exact: true }).click();
    await result(peer).waitFor();
    await result(star).waitFor({ state: 'detached' });
    assert.equal(await result(own).locator('.clew-search-byline span').first().textContent(), 'orchard');
    const pickedPerson = dialog.getByRole('button', { name: 'worker', exact: true });
    assert.equal(await pickedPerson.evaluate(node => getComputedStyle(node).outlineStyle), 'none');
    assert.equal(await pickedPerson.evaluate(node => getComputedStyle(node).fontWeight), '700');
    await shot('person');
    if (!phone) {
      await input.press('ArrowUp');
      assert.equal(await dialog.locator('.clew-search-person:focus-visible').count(), 1);
      await page.keyboard.press('ArrowDown');
      assert.equal(await input.evaluate(node => node === document.activeElement), true);
    }
    await input.press('ArrowLeft');
    await result(star).waitFor();
    const requestCount = loaded.length;
    await input.fill('Needleburrow');
    await result(peer).waitFor();
    const peerTop = (await result(peer).boundingBox()).y;
    await result(later).locator('strong.clew-search-match').getByText('Needleburrow', { exact: true }).waitFor();
    const matchedThread = result('dossier:' + peer);
    await matchedThread.locator('strong.clew-search-match').getByText('Needleburrow', { exact: true }).waitFor();
    await result(peer).locator('strong.clew-search-match').getByText('Needleburrow', { exact: true }).waitFor();
    assert.equal((await result(peer).boundingBox()).y, peerTop);
    assert(sourceReads.length >= 1 && sourceReads.length <= 2);
    assert(sourceReads.every(([, readClass]) => readClass === 'background'));
    const lateMatchSourceReads = sourceReads.length;
    const lateMatchReads = loaded.length - requestCount + lateMatchSourceReads;
    const topicLabel = matchedThread.locator('.clew-search-name-label');
    assert.equal(await topicLabel.textContent(), 'Oak shelves');
    assert.equal(await topicLabel.evaluate(node => node.scrollWidth <= node.clientWidth), true);
    assert.equal(await matchedThread.locator('.clew-search-name-line').evaluate(node =>
      node.getBoundingClientRect().height < 30 && node.scrollWidth <= node.clientWidth), true);
    for (const words of [result(peer).locator('.clew-search-excerpt'), result(later).locator('.clew-search-excerpt'),
      matchedThread.locator('.clew-search-name-excerpt')]) {
      assert(!/\s{2,}/.test(await words.textContent()));
    }
    await shot('typing');
    await input.fill('Quayside wagers');
    await result('dossier:' + other).locator('.clew-search-name-label').getByText(/^Other workshop \//).waitFor();
    await input.fill('seabird chart');
    await result(star).waitFor();
    await input.fill('oak shelves');
    await result(peer).locator('strong.clew-search-match').getByText('Oak shelves', { exact: true }).waitFor();
    await result('dossier:' + peer).waitFor();
    const held = Promise.withResolvers();
    let reject = false;
    const intercept = async route => {
      const request = route.request().postDataJSON();
      if (request.name === 'search' && request.args.query === 'seabird') await held.promise;
      if (request.name === 'search' && request.args.query === 'island' && reject) {
        reject = false;
        return route.fulfill({ status: 500, json: { error: { code: 'SYNTHETIC' } } });
      }
      await route.continue();
    };
    await page.route(origin + '/api/view', intercept);
    await input.fill('seabird');
    await result(star).waitFor();
    const pick = await active(), top = (await result(star).boundingBox()).y;
    assert.equal(pick, star);
    held.resolve();
    const unnamed = result('dossier:' + star);
    await unnamed.waitFor();
    assert.equal(await unnamed.locator('.clew-search-name-label').textContent(), 'harbor');
    assert.equal(await active(), pick);
    assert.equal((await result(star).boundingBox()).y, top);
    await input.press('ArrowDown');
    assert.equal(await active(), 'dossier:' + star);
    if (!phone) {
      const where = await result(star).boundingBox();
      await page.mouse.move(where.x + 10, where.y + 10);
      await page.mouse.move(where.x + 12, where.y + 12);
      assert.equal(await active(), star);
    }
    reject = true;
    await input.fill('island');
    await dialog.getByText("Some results couldn't load", { exact: true }).waitFor();
    await dialog.getByRole('button', { name: 'Retry' }).click();
    await dialog.getByText("Some results couldn't load", { exact: true }).waitFor({ state: 'hidden' });
    await page.unroute(origin + '/api/view', intercept);
    await input.fill('orchard');
    await result('topic:orchard').waitFor();
    await input.fill('unmatchable quartz xxyq');
    await dialog.getByText('No matches', { exact: true }).waitFor();
    await shot('empty');
    await input.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    assert.deepEqual(await caret(), before);
    await page.evaluate(([instance, peer]) => {
      sessionStorage.setItem(JSON.stringify(['clew-fold', instance, 'reader', 'trail']), JSON.stringify([[peer, true]]));
    }, [instance, peer]);
    await trigger.click();
    await input.fill('Needleburrow');
    await result(peer).waitFor();
    await result(peer).click();
    await visibleMessage(peer).waitFor().catch(async error => {
      console.error({ origin: page.url(), own, peer, star,
        recent: await page.locator('#messages [data-id]').evaluateAll(nodes => nodes.map(card => [card.dataset.id, card.hidden])),
        status: await page.locator('#reader-status').textContent(), errors });
      throw error;
    });
    assert.equal(await visibleMessage(peer).evaluate(card => card.classList.contains('lit')), true);
    await page.locator('#reply textarea').waitFor();
    assert.equal(await visibleMessage(peer).getAttribute('data-fold-lines'), null);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    assert.equal(await visibleMessage(peer).getAttribute('data-fold-lines'), null);
    assert.equal(await page.evaluate(instance => JSON.parse(sessionStorage.getItem(
      JSON.stringify(['clew-fold', instance, 'reader', 'trail'])))[0][1], instance), true);
    await page.goBack();
    await body.waitFor();
    assert.equal(await body.inputValue(), before[4]);
    if (!phone) {
      await page.locator('#topic-title').click();
      await page.keyboard.press('Meta+k');
      await page.keyboard.press('Enter');
      await visibleMessage(own).waitFor();
    }
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ engine, width, lazy: true, caret: true, keyboard: !phone, person: true, lateMatchReads, lateMatchSourceReads,
      longMessage: true, stars: true, topicNameAndThreadWords: true, unfolded: true, empty: true }));
  } finally {
    await page.close();
  }
}

async function checkPeople(page, dialog, input, engine, width) {
  const people = dialog.locator('.clew-search-people');
  const chips = people.getByRole('button');
  const more = (left, right) => page.waitForFunction(([left, right]) => {
    const row = document.querySelector('.clew-search-people');
    return row.hasAttribute('data-left') === left && row.hasAttribute('data-right') === right &&
      (getComputedStyle(row).maskImage !== 'none') === (left || right);
  }, [left, right]);
  const visible = async chip => {
    const frame = await people.boundingBox(), name = await chip.boundingBox();
    assert(name.x >= frame.x + 23 && name.x + name.width <= frame.x + frame.width - 15,
      'the active name stays outside the faded edge');
  };
  await chips.nth(9).waitFor();
  await page.evaluate(() => document.fonts.ready);
  await more(false, true);
  assert.equal(await chips.count(), 10);
  assert.equal((await people.boundingBox()).height, 44);
  assert.deepEqual(await chips.evaluateAll(buttons => buttons.flatMap(button => {
    const range = document.createRange();
    range.selectNodeContents(button);
    const tops = [...range.getClientRects()].map(rect => rect.top);
    if (new Set(tops).size === 1 && button.scrollWidth <= button.clientWidth) return [];
    return [{ name: button.textContent, tops, scrollWidth: button.scrollWidth, clientWidth: button.clientWidth }];
  })), []);
  assert((await chips.allTextContents()).includes('Build-watcher'));
  if (pictures) await page.screenshot({ path: join(pictures, [engine, width, 'people'].join('-') + '.png') });
  await input.press('ArrowUp');
  for (let i = 9; i > 0; i--) {
    await visible(chips.nth(i));
    await page.keyboard.press('ArrowLeft');
  }
  for (let i = 0; i < 10; i++) {
    if (i) await page.keyboard.press(i % 2 ? 'ArrowRight' : 'Tab');
    assert(await chips.nth(i).evaluate(node => document.activeElement === node), 'focused name at position ' + i);
    await visible(chips.nth(i));
  }
  await more(true, false);
  if (pictures) await page.screenshot({ path: join(pictures, [engine, width, 'last'].join('-') + '.png') });
  await page.keyboard.press('Shift+Tab');
  assert(await chips.nth(8).evaluate(node => document.activeElement === node));
  await visible(chips.nth(8));
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await visible(people.locator('[aria-pressed=true]'));
  await input.press('ArrowLeft');
  await input.fill('smarter-agent');
  await more(false, false);
  assert.deepEqual(await chips.allTextContents(), ['smarter-agent']);
  await chips.first().click();
  await more(true, false);
  await visible(people.locator('[aria-pressed=true]'));
  await input.fill('');
  await input.press('ArrowLeft');
  await chips.first().focus();
  await more(false, true);
  await page.keyboard.press('ArrowDown');
  console.log(JSON.stringify({ engine, width, people: 10, arrows: true, tab: true, fades: true }));
}

async function checkQuotes(browser, { origin, quotes }, width, colorScheme) {
  const phone = width === 390, engine = browser.browserType().name();
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, hasTouch: phone, colorScheme });
  page.setDefaultTimeout(8000);
  const dialog = page.getByRole('dialog', { name: 'Search' }), field = dialog.getByRole('combobox');
  const row = id => dialog.locator('[data-key="' + id + '"]');
  const words = id => row(id).locator('.clew-search-excerpt');
  const settled = () => dialog.locator('.clew-search-status:empty').waitFor({ state: 'attached' });
  const shot = async name => {
    if (pictures) await page.screenshot({ path: join(pictures, [engine, width, colorScheme, name].join('-') + '.png') });
  };
  const visits = watchPage(page), samples = [];
  try {
    await visits.goto(origin + '/clew/?topic=harbor');
    await page.locator('.message-card').first().waitFor();
    for (const indexFirst of [true, false]) {
      const late = quotes.late;
      for (const [key, term, initial, final] of [
        ['late', 'seafoam', /^Bring the binoculars/, /Look for seafoam at dawn/],
        ['cut', 'starfish', /^Matches further down$/, /I found starfish on the rocks/],
        ['oldStar', 'seagrass', /^Matches further down$/, /The seagrass is back in the cove/],
        ['appended', 'beacon', /^We followed the trail/, /^We followed the trail.{240,265}$/],
        ['afterQuote', 'headland', /^We followed the trail/, /We reached the headland at sunset/],
        ['deepOnly', 'oystercatchers', /^Matches further down$/, /^We arrived before the tide turned/],
      ]) {
        const { original, reply } = quotes[key];
        // Hold the initial page as well as the query. Otherwise a cached
        // preview can precede both responses and mask index-first failures.
        const held = Promise.withResolvers(), fetching = Promise.withResolvers();
        let sources = 0;
        const intercept = async route => {
          const { name, args } = route.request().postDataJSON();
          if (indexFirst ? (name === 'jump_today' && !args.recent) || name === 'stars' :
            name === 'search' && args.everywhere) await held.promise;
          if (name === 'source' && args.source_ref.id === reply) {
            sources++;
            await fetching.promise;
          }
          await route.continue();
        };
        await page.route(origin + '/api/view', intercept);
        const thread = row('dossier:' + original);
        try {
          if (phone) await page.locator('#clew-search').tap();
          else await page.keyboard.press('Meta+k');
          const response = page.waitForResponse(r => r.url() === origin + '/api/view' &&
            r.request().postDataJSON().name === 'search' && r.request().postDataJSON().args.everywhere);
          await field.fill(term);
          await (indexFirst ? thread : row(reply)).waitFor();
          assert.equal(await (indexFirst ? row(reply) : thread).count(), 0);
          held.resolve();
          const index = await (await response).json();
          const hit = index.groups.flatMap(group => group.results).find(item => item.id === original);
          assert.equal(hit.match.message_id, reply);
          assert(hit.excerpt.includes(term + ' beside the lighthouse'));
          assert.doesNotMatch(hit.excerpt, />/, 'the index cut off the quote marker');
          await settled();
          assert.match(await words(reply).textContent(), initial);
          assert.equal(await words(reply).locator('strong').count(), 0);
          assert.doesNotMatch(await thread.textContent(), /lighthouse/);
          if (key === 'oldStar') {
            assert.equal(await row(original).count(), 0);
            assert.equal(await dialog.locator('.clew-search-heading').getByText('Starred').count(), 1);
          } else {
            assert.equal(await words(original).locator('strong').textContent(), term);
          }
          assert.match(await row(reply).locator('.clew-search-byline').textContent(),
            key === 'appended' || key === 'afterQuote' ? /trail.*\d/ : /worker.*\d/);
          const selected = dialog.locator('[aria-selected="true"]');
          const before = await selected.getAttribute('data-key'), top = (await row(reply).boundingBox()).y;
          fetching.resolve();
          await words(reply).filter({ hasText: final }).waitFor();
          assert.equal(sources, 1, 'both visible rows share one verification');
          assert.equal(await selected.getAttribute('data-key'), before);
          assert.equal((await row(reply).boundingBox()).y, top);
          for (const target of [words(reply), thread.locator('.clew-search-name-excerpt')]) {
            assert.doesNotMatch(await target.textContent(), /lighthouse|Matches further down/);
            assert.deepEqual(await target.locator('strong').allTextContents(), key === 'deepOnly' || key === 'appended' ? [] : [term]);
          }
          if (indexFirst) {
            assert.equal(await thread.evaluate(node => node.querySelector('.clew-search-name-label')
              .getBoundingClientRect().left - node.getBoundingClientRect().left), 8);
            await shot(key);
          }
        } finally {
          held.resolve();
          fetching.resolve();
          await page.unroute(origin + '/api/view', intercept);
        }
        if (key !== 'deepOnly') {
          await field.press('Escape');
          await dialog.waitFor({ state: 'detached' });
        }
      }
      await field.fill('skylarks');
      await settled();
      const old = row('dossier:' + quotes.oldThread.original).locator('.clew-search-name-excerpt');
      await old.locator('strong').waitFor();
      assert.equal(await row(quotes.oldThread.reply).count(), 0);
      assert.match(await old.textContent(), /Two skylarks sang above the ridge/);
      await field.fill('sandpipers');
      await settled();
      assert.equal(await row(quotes.only.reply).count(), 0, 'no quote-only reply, even when starred');
      assert.equal(await words(quotes.only.original).locator('strong').textContent(), 'sandpipers');
      await field.fill('driftwood');
      await settled();
      const answer = quotes.visible.reply;
      assert.equal(await words(answer).textContent(), 'The morning tide left driftwood on the sand.');
      assert.equal(await words(answer).locator('strong').textContent(), 'driftwood');
      const targets = [words(answer), words(quotes.visible.original),
        row('dossier:' + quotes.visible.original).locator('.clew-search-name-excerpt')];
      for (let i = 0; i < targets.length; i++) {
        for (const target of targets) samples.push(await target.evaluate(measureContrast));
        if (i === 1 && indexFirst) await shot('matches');
        if (i < targets.length - 1) await field.press('ArrowDown');
      }
      for (let i = 0; i < targets.length; i++) {
        assert.equal(samples.slice(-9).filter((s, j) => j % 3 === i && s.selected).length, 1);
      }
      await field.fill('seafoam');
      await settled();
      await words(late.reply).locator('strong').waitFor();
      if (phone) await row(late.reply).tap();
      else {
        for (let step = 0; step < 3 && await row(late.reply).getAttribute('aria-selected') !== 'true'; step++) {
          await field.press('ArrowDown');
        }
        assert.equal(await row(late.reply).getAttribute('aria-selected'), 'true');
        await field.press('Enter');
      }
      await page.locator('#messages [data-id="' + late.reply + '"].lit').waitFor();
      await visits.goBack();
      await page.locator('#inline-writing-body').waitFor();
    }
    assert.deepEqual(visits.failures(), []);
    console.log(JSON.stringify({ engine, width, colorScheme, indexFirstAndLast: true, samples }));
  } finally { await page.close(); }
}

function measureContrast(words) {
  const mark = words.querySelector('.clew-search-match'), style = getComputedStyle(mark);
  const canvas = document.createElement('canvas').getContext('2d');
  function rgb(color) {
    canvas.clearRect(0, 0, 1, 1);
    canvas.fillStyle = color;
    canvas.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
    if (a !== 255) throw Error('Expected opaque color: ' + color);
    return [r, g, b];
  }
  function luminance(color) {
    const [r, g, b] = rgb(color).map(value => value / 255).map(value =>
      value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
    return .2126 * r + .7152 * g + .0722 * b;
  }
  function contrast(foreground, background) {
    const a = luminance(foreground), b = luminance(background);
    const ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
    if (ratio < 4.5) throw Error('Insufficient contrast: ' + ratio);
    return +ratio.toFixed(2);
  }
  const patch = rgb(style.backgroundColor);
  if (Math.max(...patch) - Math.min(...patch) > 12 || +style.fontWeight < 700) throw Error('Expected a bold match on a neutral patch');
  const around = getComputedStyle(words).color;
  if (String(rgb(around)) !== String(rgb(style.getPropertyValue('--read'))) ||
      String(rgb(style.color)) !== String(rgb(style.getPropertyValue('--ink')))) throw Error('Unexpected text colors');
  const row = words.closest('[role=option]');
  const surface = words.closest('.clew-search-bubble, .clew-search-sheet');
  return { selected: row.getAttribute('aria-selected') === 'true',
    match: contrast(style.color, style.backgroundColor), surrounding: contrast(around, getComputedStyle(surface).backgroundColor) };
}

async function checkNarrowShortcuts(browser, origin, width) {
  for (const [tab, panel] of [['.open-team', '#team-list'], ['[data-knowledge]', '#knowledge']]) {
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    page.setDefaultTimeout(8000);
    try {
      await page.goto(origin + '/clew/?topic=harbor');
      await page.locator('#messages .message-card:not([hidden])').first().waitFor();
      await page.locator(tab).click();
      const trigger = page.locator(panel + ' .clew-phone-nav button[aria-haspopup="dialog"]');
      await trigger.waitFor();
      await page.evaluate(() => document.activeElement.blur());
      assert(await page.evaluate(() => document.activeElement === document.body));
      await page.keyboard.press('Meta+k');
      const dialog = page.getByRole('dialog', { name: 'Search' });
      const input = dialog.getByRole('combobox');
      await input.waitFor();
      assert(await input.evaluate(node => node === document.activeElement));
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      assert(await trigger.evaluate(node => node === document.activeElement));
      console.log(JSON.stringify({ engine: browser.browserType().name(), width, panel, keyboard: true, escape: true }));
    } finally {
      await page.close();
    }
  }
}

try {
  const { value } = await lines.next();
  assert(value, 'Synthetic Search fixture failed to start');
  const data = JSON.parse(value);
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    try {
      for (const width of [1440, 390]) {
        await run(browser, data, width);
        for (const scheme of ['dark', 'light']) await checkQuotes(browser, data, width, scheme);
      }
      for (const width of [390, 1024]) await checkNarrowShortcuts(browser, data.origin, width);
    }
    finally { await browser.close(); }
  }
} finally {
  host.stdin.end();
  await ended;
}
