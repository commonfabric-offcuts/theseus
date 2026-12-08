import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';

const [out] = process.argv.slice(2);
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit } = fixtureControl(fixture);
const item = 'notebook-swipe';
const observations = [];
let browser;

async function finger(cdp, locator, { x = 16, y = 0.5 } = {}) {
  const box = await locator.boundingBox();
  assert.ok(box);
  const start = { x: Math.round(box.x + x), y: Math.round(box.y + box.height * y) };
  const send = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });
  await send('touchStart', [start]);
  return {
    move: (dx, dy = 0) => send('touchMove', [{ x: start.x + dx, y: start.y + dy }]),
    lift: () => send('touchEnd', []),
    cancel: () => send('touchCancel', []),
  };
}

const pullVisual = sheet => sheet.evaluate(node => ({
  offset: Number.parseFloat(getComputedStyle(node).translate) || 0,
  backdrop: Number(getComputedStyle(node, '::backdrop').opacity),
}));

async function visit(context, origin, phone) {
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(6000);
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  const opener = page.locator(`#messages a[href$="page=${item}"]`);
  const sheet = page.locator('#notebook-sheet-dialog');
  const backdrop = () => sheet.evaluate(node => Number(getComputedStyle(node, '::backdrop').opacity));
  const press = target => phone ? target.tap() : target.click();
  const open = async () => {
    await press(opener);
    await sheet.locator('.deck-card').first().waitFor();
    await sheet.evaluate(node => Promise.all(node.getAnimations({ subtree: true })
      .filter(animation => animation.effect.getTiming().iterations === 1)
      .map(animation => animation.finished.catch(() => {}))));
  };
  const destination = () => page.evaluate(() => ({
    url: location.pathname + location.search, scrollX, scrollY,
    focus: document.activeElement.getAttribute('href') || document.activeElement.id || document.activeElement.tagName,
  }));
  return { page, errors, sheet, open, backdrop, destination };
}

try {
  const { origin, actor } = await control({ method: 'ready' });
  const columns = Array.from({ length: 38 }, (_, index) => String(index + 1));
  const tableRow = cells => `| ${cells.join(' | ')} |`;
  const wideTable = [tableRow(columns), tableRow(columns.map(() => '---')),
    tableRow(columns.map(() => '12'))].join('\n');
  const body = ['## Weather report', wideTable,
    ...Array.from({ length: 24 }, (_, index) => `## Field note ${index + 1}\n\nSaved words for this card.`)].join('\n\n');
  const seeded = await control({ method: 'agent_page', operation_id: 'seed-swipe-page', item_id: item,
    topic_id: 't1', title: 'Coastal survey', body });
  assert.equal(seeded.status, 'committed');
  const href = `/?topic=t1&page=${item}`;
  const linked = await control({ method: 'agent_message', operation_id: 'link-swipe-page', topic_id: 't1',
    sender: 'person', source: 'topic', read: true,
    divergence_reason: 'Separate browser fixture.', body: `Open the survey Notebook: ${origin}${href}` });
  assert.equal(linked.status, 'committed');
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: 'light' });
  await phone.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
  const { page, errors, sheet, open, backdrop, destination } = await visit(phone, origin, true);
  const cdp = await phone.newCDPSession(page);
  const header = sheet.locator('.notebook-sheet-head');
  const close = sheet.getByRole('button', { name: 'Close, keeping your writing' });
  const scroller = sheet.locator('.notebook-sheet-page:not([hidden])');
  const editor = sheet.locator('.deck-editor:not([hidden])');
  await open();
  const moreThanThird = Math.ceil((await sheet.evaluate(node => node.clientWidth)) / 3) + 8;
  const swipeFrom = async (surface, point) => {
    const swipe = await finger(cdp, surface, point);
    await swipe.move(moreThanThird);
    await swipe.lift();
  };
  const waitForRest = () => page.waitForFunction(() => !document.querySelector('#notebook-sheet-dialog').dataset.notebookSwipe);

  await sheet.getByRole('button', { name: 'New card (Return)' }).tap();
  const draft = 'Draft saved in the open card editor.';
  await editor.fill(draft);
  await close.focus();
  await page.keyboard.press('Escape');
  await sheet.waitFor({ state: 'hidden' });
  const escaped = await destination();
  assert.equal(new URL(escaped.focus, origin).searchParams.get('page'), item, JSON.stringify(escaped));
  await open();
  assert.equal(await editor.inputValue(), draft, 'Escape keeps the editor and its exact words');

  let pull = await finger(cdp, editor);
  await pull.move(moreThanThird);
  await pull.lift();
  assert.equal(await editor.inputValue(), draft, 'a swipe starting in the editor keeps the page and the draft');

  for (let repeat = 0; repeat < 2; repeat++) {
    await close.focus();
    const left = (await sheet.boundingBox()).x;
    pull = await finger(cdp, header);
    if (repeat === 0) {
      await delay(120);
      await pull.move(55);
      assert.ok(Math.abs((await sheet.boundingBox()).x - left - 55) <= 1, 'sheet follows a short pull');
      assert.ok(await backdrop() < 1, 'backdrop fades during the pull');
      await page.screenshot({ path: join(out, 'phone-pulling.png') });
      await delay(120);
      await pull.lift();
      await page.waitForFunction(() => !document.querySelector('#notebook-sheet-dialog').dataset.notebookSwipe);
      assert.ok(Math.abs((await sheet.boundingBox()).x - left) <= 1, 'short pull springs back');
      pull = await finger(cdp, header);
      await pull.move(65);
      await pull.cancel();
      await page.waitForFunction(() => !document.querySelector('#notebook-sheet-dialog').dataset.notebookSwipe);
      assert.equal(await sheet.isVisible(), true, 'cancelled pull leaves the sheet open');
      pull = await finger(cdp, header);
    }
    await pull.move(moreThanThird);
    assert.equal(await sheet.isVisible(), true, 'crossing the threshold waits for lift');
    await pull.lift();
    await sheet.waitFor({ state: 'hidden' });
    assert.deepEqual(await destination(), escaped, 'swipe returns to the same destination, scroll and focus as Escape');
    if (repeat === 0) await page.screenshot({ path: join(out, 'phone-returned.png'), animations: 'disabled' });
    await open();
    assert.equal(await editor.inputValue(), draft, 'reopening after swipe restores the same editor and words');
  }

  const finishFromEditor = async (method, action) => {
    assert.equal(await editor.evaluate(node => document.activeElement === node), true, `${method} starts in the focused editor`);
    assert.equal(await editor.inputValue(), draft);
    await action();
    assert.equal(await sheet.isVisible(), true, `${method} finishes the editor before closing the sheet`);
    await editor.waitFor({ state: 'detached' });
    const focused = await sheet.evaluate(node => {
      const card = node.ownerDocument.activeElement;
      return card.matches('.deck-card[aria-current=true]') && card.querySelector('.deck-title').textContent;
    });
    assert.equal(focused, draft, `${method} focuses the finished card with its exact words`);
    return { open: true, editorFinished: true, focused };
  };
  const newCard = sheet.getByRole('button', { name: 'New card (Return)' });
  const byEscape = await finishFromEditor('Escape', () => page.keyboard.press('Escape'));
  await newCard.tap();
  const saveDraft = page.waitForResponse(response => response.url().endsWith('/api/command') &&
    response.request().postDataJSON()?.kind === 'memory.revise');
  saveDraft.catch(() => {});
  await editor.fill(draft);
  const touchLocalPull = await finger(cdp, header);
  let touchLocalMotion;
  const bySwipe = await finishFromEditor('header swipe', async () => {
    await touchLocalPull.move(60);
    const quarter = await pullVisual(sheet);
    assert.deepEqual(quarter, { offset: 15, backdrop: 1 }, 'local touch action pulls at a quarter distance with no fade');
    await touchLocalPull.move(moreThanThird);
    const capped = await pullVisual(sheet);
    assert.deepEqual(capped, { offset: 24, backdrop: 1 }, 'local touch action caps the pull with no fade');
    touchLocalMotion = { quarter, capped };
    await page.screenshot({ path: join(out, 'phone-local-pull.png') });
    await touchLocalPull.lift();
  });
  assert.deepEqual(bySwipe, byEscape);
  assert.equal((await (await saveDraft).json()).status, 'committed');
  const current = await control({ method: 'agent_view', actor, name: 'memory_current', args: { item_id: item } });
  assert.equal(current.body.split(draft).length - 1, 2, 'Core keeps the exact card words from both paths');
  await waitForRest();
  pull = await finger(cdp, header);
  await pull.move(moreThanThird);
  await pull.lift();
  await sheet.waitFor({ state: 'hidden' });
  assert.deepEqual(await destination(), escaped, 'a second header swipe closes and restores feed focus');
  await open();

  await newCard.tap();
  const composingWord = 'こんにちは';
  const readComposition = () => page.evaluate(() => window.cardCompositionEvents);
  await editor.evaluate(node => {
    window.cardCompositionEvents = [];
    for (const type of ['compositionstart', 'compositionend']) {
      node.addEventListener(type, event => window.cardCompositionEvents.push({ type, data: event.data, trusted: event.isTrusted }));
    }
  });
  const saveComposition = page.waitForResponse(response => response.url().endsWith('/api/command') &&
    response.request().postDataJSON()?.kind === 'memory.revise');
  saveComposition.catch(() => {});
  await cdp.send('Input.imeSetComposition', {
    text: composingWord, selectionStart: composingWord.length, selectionEnd: composingWord.length,
  });
  assert.equal(await editor.inputValue(), composingWord);
  assert.equal(await editor.evaluate(node => node === document.activeElement), true);
  assert.deepEqual(await readComposition(), [{ type: 'compositionstart', data: '', trusted: true }]);
  await swipeFrom(header);
  await waitForRest();
  assert.equal(await editor.count(), 0, 'a header swipe finishes a composing card');
  assert.equal(await sheet.isVisible(), true, 'a header swipe keeps the Notebook open after finishing composition');
  const compositionEvents = await readComposition();
  assert.deepEqual(compositionEvents.map(({ type, data }) => ({ type, data })), [
    { type: 'compositionstart', data: '' },
    { type: 'compositionend', data: composingWord },
  ]);
  const compositionFocus = await sheet.evaluate(node => {
    const card = node.ownerDocument.activeElement;
    return card.matches('.deck-card[aria-current=true]') && card.querySelector('.deck-title').textContent;
  });
  assert.equal(compositionFocus, composingWord, 'the finished card has focus and the composed word');
  assert.equal((await (await saveComposition).json()).status, 'committed');
  const composed = await control({ method: 'agent_view', actor, name: 'memory_current', args: { item_id: item } });
  assert.ok(composed.body.includes(`## ${composingWord}\n`), 'Core retains the exact composed title');

  const firstCard = scroller.locator('.deck-card[data-index="0"]');
  const secondCard = scroller.locator('.deck-card[data-index="1"]');
  const ask = scroller.locator('.deck-ask-field');
  const openAsk = async () => {
    await firstCard.locator('.deck-menu').tap();
    await page.getByRole('menuitem', { name: 'Chat about this…' }).tap();
    await ask.waitFor();
  };
  const escape = () => page.keyboard.press('Escape');
  const editorActions = [['Escape', escape], ['header swipe', () => swipeFrom(header)]];
  const question = 'Keep these exact unsent words.';
  const askResults = [];
  for (const [method, act] of editorActions) {
    await openAsk();
    await ask.fill(question);
    assert.equal(await ask.evaluate(node => node === document.activeElement), true);
    await act();
    assert.equal(await sheet.isVisible(), true, `${method} leaves the Notebook open after dismissing the Ask`);
    await ask.waitFor({ state: 'detached' });
    assert.equal(await firstCard.evaluate(node => node === document.activeElement), true);
    await waitForRest();
    await openAsk();
    assert.equal(await ask.inputValue(), question, `${method} keeps the unsent Ask words`);
    askResults.push({ method, kept: await ask.inputValue(), open: await sheet.isVisible() });
    await escape();
  }

  await firstCard.focus();
  const selectionResults = [];
  for (const [method, act] of editorActions) {
    if (await secondCard.getAttribute('aria-current') === 'true') await page.keyboard.press('ArrowUp');
    assert.equal(await firstCard.getAttribute('aria-current'), 'true');
    await page.keyboard.press('Shift+ArrowDown');
    assert.equal(await scroller.locator('.deck-selected').count(), 2);
    await act();
    assert.equal(await sheet.isVisible(), true, `${method} keeps the sheet open after clearing a card selection`);
    const selected = await scroller.locator('.deck-selected').count();
    const focusOnCard = await secondCard.evaluate(node => node === document.activeElement);
    assert.equal(selected, 0);
    assert.equal(focusOnCard, true);
    selectionResults.push({ method, selected, focusOnCard });
    await waitForRest();
  }

  const titleField = sheet.getByRole('textbox', { name: 'Page title', exact: true });
  const renameResults = [];
  for (const [method, act] of [['Escape', escape], ['page swipe', () => swipeFrom(scroller, { x: 6, y: 0.12 })]]) {
    await sheet.getByRole('button', { name: 'Rename', exact: true }).tap();
    await titleField.fill(`Coastal survey ${method}`);
    assert.equal(await titleField.evaluate(node => node === document.activeElement), true);
    await act();
    assert.equal(await sheet.isVisible(), true, `${method} keeps the sheet open after renaming`);
    await titleField.waitFor({ state: 'hidden' });
    const title = await sheet.locator('#notebook-sheet-title').innerText();
    const focusInEditor = await editor.evaluate(node => node === document.activeElement);
    assert.equal(title, `Coastal survey ${method}`);
    assert.equal(focusInEditor, true);
    renameResults.push({ method, title, focusInEditor });
    await escape();
    await waitForRest();
  }

  const table = scroller.locator('.md-table-wrap').first();
  await table.scrollIntoViewIfNeeded();
  const tableStart = await table.evaluate(node => {
    node.scrollLeft = 230;
    return node.scrollLeft;
  });
  assert.ok(tableStart > 2, 'the fixture genuinely overflows sideways');
  pull = await finger(cdp, table);
  await pull.move(40);
  await pull.move(moreThanThird);
  await pull.lift();
  await page.waitForFunction(prior => document.querySelector('#notebook-sheet-dialog .md-table-wrap').scrollLeft < prior, tableStart);
  const tableAfterRightSwipe = await table.evaluate(node => node.scrollLeft);
  assert.equal(await sheet.isVisible(), true, 'wide content scrolls horizontally while the sheet stays open');
  await page.screenshot({ path: join(out, 'phone-wide-content.png') });
  await table.evaluate(node => node.scrollLeft = 0);
  pull = await finger(cdp, table);
  await pull.move(moreThanThird);
  await pull.lift();
  assert.equal(await sheet.isVisible(), true, 'a wide table still owns the swipe at its edge');

  await scroller.evaluate(node => node.scrollTop = 0);
  const card = scroller.locator('.deck-card').nth(1);
  pull = await finger(cdp, card);
  await pull.move(0, -35);
  await pull.move(0, -120);
  await pull.lift();
  await page.waitForFunction(() => document.querySelector('#notebook-sheet-dialog .notebook-sheet-page').scrollTop > 20);
  assert.equal(await sheet.isVisible(), true, 'vertical touch scrolls the cards while the sheet stays open');
  observations.push({ device: '390px Chrome for Testing touch', escaped, focusedEditor: { byEscape, bySwipe },
    localMotion: touchLocalMotion,
    composition: { events: compositionEvents, focused: compositionFocus, saved: composingWord },
    asks: askResults, selection: selectionResults, rename: renameResults,
    tableStart, tableAfterRightSwipe,
    verticalScroll: await scroller.evaluate(node => node.scrollTop), draft, closesAndReopens: 2 });

  pull = await finger(cdp, header);
  await pull.move(70);
  await pull.lift();
  await sheet.waitFor({ state: 'hidden' });
  assert.deepEqual(await destination(), escaped, 'a fast flick also closes to the Escape destination');
  await open();

  await page.emulateMedia({ reducedMotion: 'reduce' });
  const paperFlight = page.locator('.paper-ghost');
  await paperFlight.waitFor({ state: 'detached' });
  const rest = (await sheet.boundingBox()).x;
  pull = await finger(cdp, header);
  await pull.move(moreThanThird);
  assert.equal((await sheet.boundingBox()).x, rest, 'reduced motion keeps the sheet still during a committed swipe');
  assert.equal(await backdrop(), 1, 'reduced motion keeps the backdrop still');
  await pull.lift();
  await sheet.waitFor({ state: 'hidden' });
  assert.deepEqual(await destination(), escaped);
  assert.equal(await paperFlight.count(), 0, 'reduced motion has no departure flight');
  assert.deepEqual(errors, []);
  await phone.close();

  const desktop = await browser.newContext({ viewport: { width: 1280, height: 850 }, colorScheme: 'dark' });
  const wideVisit = await visit(desktop, origin, false);
  await wideVisit.open();
  assert.equal(await wideVisit.sheet.evaluate(node => node.classList.contains('notebook-docked')), true);
  await wideVisit.page.screenshot({ path: join(out, 'desktop-dark.png'), animations: 'disabled' });
  const deskCards = wideVisit.sheet.locator('.notebook-sheet-page:not([hidden])');
  await deskCards.hover();
  await wideVisit.page.mouse.wheel(-2, 1);
  for (let step = 0; step < 40; step++) await wideVisit.page.mouse.wheel(-4, 30);
  await delay(220);
  assert.equal(await wideVisit.sheet.isVisible(), true, 'mostly vertical wheel input keeps the Notebook open');
  const wheelScroll = await deskCards.evaluate(node => node.scrollTop);
  assert.ok(wheelScroll > 100, 'rightward drift does not stop vertical wheel scrolling');

  const deskHead = wideVisit.sheet.locator('.notebook-sheet-head');
  const deskEditor = wideVisit.sheet.locator('.deck-editor:not([hidden])');
  await wideVisit.sheet.getByRole('button', { name: 'New card (Return)' }).click();
  const wheelDraft = 'Card finished by the trackpad.';
  await deskEditor.fill(wheelDraft);
  await deskHead.hover();
  const deskWidth = await wideVisit.sheet.evaluate(node => node.clientWidth);
  const deskPage = wideVisit.page;
  await deskPage.mouse.wheel(-60, 0);
  await deskPage.waitForFunction(() => document.querySelector('#notebook-sheet-dialog').dataset.notebookSwipe === 'pulling');
  const quarter = await pullVisual(wideVisit.sheet);
  assert.deepEqual(quarter, { offset: 15, backdrop: 1 }, 'local trackpad action pulls at a quarter distance with no fade');
  await deskPage.mouse.wheel(-Math.ceil(deskWidth / 3) - 5, 0);
  await deskPage.waitForFunction(() => document.querySelector('#notebook-sheet-dialog').style.getPropertyValue('--notebook-swipe-x') !== '15px');
  const capped = await pullVisual(wideVisit.sheet);
  assert.deepEqual(capped, { offset: 24, backdrop: 1 }, 'local trackpad action caps the pull with no fade');
  await deskEditor.waitFor({ state: 'detached' });
  assert.equal(await wideVisit.sheet.isVisible(), true, 'trackpad release finishes the focused card before closing');
  assert.equal(await deskPage.evaluate(() => document.activeElement.querySelector('.deck-title')?.textContent), wheelDraft);
  await deskPage.waitForFunction(() => !document.querySelector('#notebook-sheet-dialog').dataset.notebookSwipe);

  await wideVisit.sheet.getByRole('button', { name: 'Close, keeping your writing' }).focus();
  await deskPage.keyboard.press('Escape');
  await wideVisit.sheet.waitFor({ state: 'hidden' });
  const desktopEscape = await wideVisit.destination();
  await wideVisit.open();

  const deskX = (await wideVisit.sheet.boundingBox()).x;
  const foldsFeed = request => request.url().endsWith('/api/command') &&
    request.postDataJSON()?.kind === 'message.fold';
  const feedFolds = [];
  wideVisit.page.on('request', request => { if (foldsFeed(request)) feedFolds.push(request); });
  await deskHead.hover();
  await deskPage.mouse.wheel(-45, 0);
  const belowThresholdPause = delay(210);
  await deskPage.waitForFunction(() => document.querySelector('#notebook-sheet-dialog').dataset.notebookSwipe === 'pulling');
  const shortPull = await pullVisual(wideVisit.sheet);
  await belowThresholdPause;
  await deskPage.mouse.wheel(-35, 0);
  await deskPage.waitForFunction(offset => Number.parseFloat(
    document.querySelector('#notebook-sheet-dialog').style.getPropertyValue('--notebook-swipe-x')) > offset, shortPull.offset);
  assert.equal(await wideVisit.sheet.isVisible(), true, 'the resumed pull below a third leaves the page open');
  await deskPage.waitForFunction(() => !document.querySelector('#notebook-sheet-dialog').dataset.notebookSwipe);
  assert.equal((await wideVisit.sheet.boundingBox()).x, deskX, 'a short release springs back');

  const distance = Math.ceil(deskWidth / 3) + 5;
  await deskHead.hover();
  await wideVisit.sheet.evaluate(node => {
    const times = window.notebookReverseWheel = [];
    const listeners = new AbortController();
    node.addEventListener('wheel', event => {
      if (!event.isTrusted || event.deltaX === 0) return;
      times.push(event.timeStamp);
      if (times.length === 2) listeners.abort();
    }, { capture: true, signal: listeners.signal });
  });
  await deskPage.mouse.wheel(-distance, 0);
  const reversePause = delay(200);
  await deskPage.waitForFunction(offset => document.querySelector('#notebook-sheet-dialog')
    .style.getPropertyValue('--notebook-swipe-x') === `${offset}px`, distance);
  await reversePause;
  await deskPage.mouse.wheel(distance - 45, 0);
  assert.equal(await wideVisit.sheet.isVisible(), true, 'a ready pull stays open through the 200 ms pause and reversal');
  await deskPage.waitForFunction(() => document.querySelector('#notebook-sheet-dialog')
    .style.getPropertyValue('--notebook-swipe-x') === '45px');
  const reverseTimes = await deskPage.evaluate(() => window.notebookReverseWheel);
  assert.equal(reverseTimes.length, 2);
  const reversalPauseMs = Math.round(reverseTimes[1] - reverseTimes[0]);
  assert.ok(reversalPauseMs >= 190 && reversalPauseMs < 250, `the reversal arrives within the same wheel stream (observed ${reversalPauseMs} ms)`);
  await deskPage.waitForFunction(() => !document.querySelector('#notebook-sheet-dialog').dataset.notebookSwipe);
  assert.equal(await wideVisit.sheet.isVisible(), true, 'reversing a ready pull cancels the close');
  assert.equal((await wideVisit.sheet.boundingBox()).x, deskX, 'the cancelled pull springs back');

  const wheelClose = async momentum => {
    await deskHead.hover();
    await wideVisit.sheet.evaluate(node => {
      const trace = window.notebookWheelClose = { wheelCount: 0 };
      const onWheel = event => {
        if (!event.isTrusted || event.deltaX === 0 || !node.contains(event.target)) return;
        trace.lastWheel = performance.now();
        trace.wheelCount++;
      };
      window.addEventListener('wheel', onWheel, true);
      const close = new MutationObserver(() => {
        if (node.open) return;
        trace.closeAt = performance.now();
        trace.flightX = Number.parseFloat([...document.querySelectorAll('.paper-ghost')].at(-1)?.style.left);
        window.removeEventListener('wheel', onWheel, true);
        close.disconnect();
      });
      close.observe(node, { attributeFilter: ['open'] });
    });
    await deskPage.mouse.wheel(-distance, 0);
    await deskPage.waitForFunction(x => document.querySelector('#notebook-sheet-dialog').getBoundingClientRect().left > x, deskX);
    for (let event = 0; event < momentum; event++) await deskPage.mouse.wheel(-1, 0);
    await deskPage.waitForFunction(() => window.notebookWheelClose.closeAt !== undefined);
    const trace = await deskPage.evaluate(() => window.notebookWheelClose);
    const idle = Math.round(trace.closeAt - trace.lastWheel);
    assert.equal(trace.wheelCount, 1 + momentum);
    if (momentum) assert.ok(idle <= 100, `a momentum tail closes promptly (observed ${idle} ms)`);
    else assert.ok(idle >= 240 && idle <= 285, `a ready pull closes at the end of the wheel stream (observed ${idle} ms)`);
    assert.ok(Math.abs(trace.flightX - (deskX + distance + momentum)) <= 2, JSON.stringify(trace));
    await wideVisit.sheet.waitFor({ state: 'hidden' });
    assert.deepEqual(await wideVisit.destination(), desktopEscape, 'the swipe closes to the Escape destination');
    return idle;
  };
  const momentumCloseMs = await wheelClose(4);
  await delay(270);
  await wideVisit.open();
  const noMomentumCloseMs = await wheelClose(0);
  const closedTo = await wideVisit.destination();

  const feedLink = wideVisit.page.locator(`#messages a[href$="page=${item}"]`);
  await feedLink.hover();
  await wideVisit.page.mouse.wheel(-105, 0);
  await delay(100);
  assert.equal(feedFolds.length, 0, 'the wheel tail cannot fold the feed message after closing');
  await delay(270);
  const freshFold = wideVisit.page.waitForRequest(foldsFeed);
  await wideVisit.page.mouse.wheel(-105, 0);
  await freshFold;
  assert.equal(feedFolds.length, 1, 'a fresh wheel stream can still fold the feed message');
  assert.deepEqual(wideVisit.errors, []);
  observations.push({ device: '1280px Chrome for Testing wheel events', deskWidth, wheelScroll,
    localMotion: { quarter, capped },
    underThresholdPauseMs: 210, reversalPauseMs, momentumCloseMs, noMomentumCloseMs,
    feedFoldsBeforeFreshStream: 0, destination: closedTo });
  await desktop.close();
} finally {
  await browser?.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(join(out, 'observations.json'), JSON.stringify({ observations, fixtureExit,
    browserClosed: browser ? !browser.isConnected() : null }, null, 2) + '\n');
  assert.deepEqual(fixtureExit, { code: 0, signal: null });
}
console.log('Notebook swipe: phone motion, Escape parity, draft, scroll, reduced motion and desktop wheel passed.');
