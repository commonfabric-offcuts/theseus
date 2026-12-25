import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const { webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const dir = dirname(fileURLToPath(import.meta.url));
const [output, ...options] = process.argv.slice(2);
const control = options.includes('--control');
const selectionArgs = options.filter(option => option !== '--control');
if (!output || selectionArgs.length && (selectionArgs.length !== 2 || selectionArgs[0] !== '--only' || !selectionArgs[1])) {
  throw Error('Usage: node tests/phone_pan_639_native.mjs OUTPUT [--control] [--only REGEX]');
}
const selection = selectionArgs.length ? new RegExp(selectionArgs[1], 'i') : null;
await mkdir(output, { recursive: true });

const dimensions = { width: 390, height: 844 };
const guard = 'data-pan-guard';
const results = [];
let expectedCount;
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const child = spawn('/usr/bin/python3', ['-IB', join(dir, 'fixtures/phone_pan_639.py')]);
const fixture = fixtureControl(child);

function geometry({ width, guard }) {
  const html = document.documentElement;
  const root = document.querySelector('dialog:modal') ?? document.body;
  const style = element => getComputedStyle(element);
  const clipped = new Set(['auto', 'scroll', 'hidden', 'clip']);
  const excludes = element => {
    for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      if (clipped.has(style(parent).overflowX)) return true;
    }
    return false;
  };
  const selector = element => {
    if (element.id) return '#' + CSS.escape(element.id);
    return element.localName + [...element.classList].slice(0, 2).map(name => '.' + CSS.escape(name)).join('');
  };
  const describeElement = element => ({
    selector: element.parentElement ? selector(element.parentElement) + ' > ' + selector(element) : selector(element),
    words: (element.getAttribute('aria-label') || element.textContent).trim().replace(/\s+/g, ' ').slice(0, 64),
  });
  const edges = [];
  const sidewaysScrollers = [];
  const intentionalScrollers = '.md-table-wrap, .md-pre, .team-agent-card .agent-output-grid';
  const nodes = root === document.body ? root.querySelectorAll('*') : [root, ...root.querySelectorAll('*')];
  for (const element of nodes) {
    if (element.closest('[hidden],[inert]') || !element.getClientRects().length) continue;
    const rect = element.getBoundingClientRect(), computed = style(element);
    if (computed.visibility !== 'visible' || !rect.width || !rect.height ||
        computed.clip !== 'auto' || computed.clipPath === 'inset(50%)') continue;
    if (['auto', 'scroll'].includes(computed.overflowX) && element.scrollWidth > element.clientWidth + 1 &&
        !element.matches(intentionalScrollers)) {
      sidewaysScrollers.push({ ...describeElement(element), clientWidth: element.clientWidth, scrollWidth: element.scrollWidth });
    }
    if (excludes(element)) continue;
    const right = Math.max(rect.right, computed.overflowX === 'visible' ? rect.left + element.scrollWidth : rect.right);
    if (right > width + .5 || rect.left < -.5) {
      let depth = 0;
      for (let parent = element.parentElement; parent; parent = parent.parentElement) depth++;
      edges.push({ ...describeElement(element), depth, left: Math.round(rect.left * 10) / 10, right: Math.round(right * 10) / 10 });
    }
  }
  return { documentWidth: document.scrollingElement.scrollWidth, innerWidth, scale: visualViewport.scale,
    visualWidth: visualViewport.width, guard: html.hasAttribute(guard), pageOverflow: style(html).overflowX,
    bodyOverflow: style(document.body).overflowX, bodyOverflowY: style(document.body).overflowY, sidewaysScrollers,
    beyond: edges.sort((left, right) => Math.round(right.right) - Math.round(left.right) || right.depth - left.depth)
      .slice(0, 3).map(({ depth, ...edge }) => edge) };
}

const fits = reading => reading.documentWidth <= dimensions.width && reading.innerWidth === dimensions.width &&
  Math.abs(reading.visualWidth - dimensions.width) < .5 && reading.scale === 1 && !reading.beyond.length && !reading.sidewaysScrollers.length;
const describe = reading => `document=${reading.documentWidth}px, viewport=${reading.innerWidth}px, visual=${reading.visualWidth}px at ${reading.scale}×`;
const tick = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

async function checkLocalScroll(locator) {
  return locator.evaluate(element => {
    const left = window.scrollX;
    element.scrollLeft = 0;
    const range = element.scrollWidth - element.clientWidth;
    element.scrollLeft = Math.min(80, range);
    const moved = element.scrollLeft;
    element.scrollLeft = 0;
    const overflow = getComputedStyle(element).overflowX;
    return { range, moved, overflow, pageX: window.scrollX,
      passed: ['auto', 'scroll'].includes(overflow) && range > 0 && moved > 0 && window.scrollX === left };
  });
}

async function checkTodayControls(page, dossier) {
  return page.evaluate(({ width, dossier }) => {
    const phoneHeader = document.querySelector('.topic-header-bar[data-phone]');
    const phoneChip = '.phone-header-controls:not([hidden]) #phone-for-you:not([hidden])';
    let waitingSelector = '#topic-description .topic-state';
    if (phoneHeader) {
      waitingSelector = document.querySelector(phoneChip) ? phoneChip : '.topic-header-bar[data-phone] .topic-header-wait';
    }
    const controls = ['#rail-open', '#things-open', '#topic-title', waitingSelector,
      '#page-notices .notice:not([hidden])', `#messages [data-stack="${dossier}"] .dossier-cover`];
    const results = controls.map(selector => {
      const element = document.querySelector(selector), box = element?.getBoundingClientRect();
      return { selector, left: box?.left ?? null, right: box?.right ?? null,
        passed: Boolean(box?.width && box.left >= -.5 && box.right <= width + .5) };
    });
    const waiting = document.querySelector(waitingSelector);
    const range = document.createRange();
    range.selectNodeContents(waiting);
    const text = range.getBoundingClientRect(), pill = waiting.getBoundingClientRect();
    const waitingTextFits = text.bottom <= pill.bottom + .5;
    return { controls: results, waitingTextFits, passed: waitingTextFits && results.every(result => result.passed) };
  }, { width: dimensions.width, dossier });
}

async function checkStickyHeader(dialog) {
  return dialog.evaluate(sheet => {
    sheet.scrollTop = 0;
    const header = sheet.querySelector('.team-sheet-header');
    const before = header.getBoundingClientRect().top;
    sheet.scrollTop = 100;
    const moved = sheet.scrollTop;
    const after = header.getBoundingClientRect().top;
    sheet.scrollTop = 0;
    return { moved, before, after, passed: moved > 0 && Math.abs(before - after) < 1 };
  });
}

// A saved draft can still have background reads in flight. Watch from navigation
// so even a slow opening read finishes before the fixture reloads the document.
function watchComposerRequests(page) {
  const paths = new Set(['/api/view', '/api/command', '/api/bootstrap']);
  const pending = new Set();
  let lastFinish = 0;
  page.on('request', request => {
    if (paths.has(new URL(request.url()).pathname)) pending.add(request);
  });
  const finish = request => {
    if (pending.delete(request)) lastFinish = performance.now();
  };
  page.on('requestfinished', finish);
  page.on('requestfailed', finish);
  return async () => {
    // Allow the 500 ms freshness poll and its first retry jitter (up to 99 ms).
    const start = performance.now();
    while (pending.size || performance.now() - Math.max(start, lastFinish) < 700) {
      assert.ok(performance.now() - start < 7000, 'composer requests did not settle before reload');
      await page.waitForTimeout(50);
    }
  };
}

async function checkKeyboardArrival(page, waitForRequests) {
  const field = page.locator('#new-message-sheet:not([open]) #inline-writing-body');
  const draft = 'The first line is saved.\nKeep the caret on this line.';
  await field.fill(draft);
  await page.locator('#inline-save-state[data-save="saved"]').waitFor();
  await waitForRequests();
  await page.reload();
  await page.locator('body[data-ready=true]').waitFor();
  await page.waitForFunction(words => document.querySelector('#inline-writing-body')?.value === words, draft);
  await field.tap();
  // Model the visual viewport left by the software keyboard while the
  // field has focus. WebKit still lays out the real page and native caret.
  await page.setViewportSize({ ...dimensions, height: 430 });
  try {
    await field.evaluate(node => {
      node.setSelectionRange(node.value.length, node.value.length);
      const top = visualViewport.offsetTop + visualViewport.height * 0.55;
      window.scrollBy({ top: node.getBoundingClientRect().top - top, behavior: 'instant' });
    });
    const measure = () => field.evaluate(async node => {
      const { caretRect } = await import('/notebook-caret.mjs');
      return { caret: caretRect(node)?.top, focus: document.activeElement === node, words: node.value,
        selection: [node.selectionStart, node.selectionEnd], height: visualViewport.height,
        width: visualViewport.width, visibleFrom: visualViewport.offsetTop };
    });
    await tick(page);
    const before = await measure();
    assert.ok(before.height < dimensions.height && Math.abs(before.width - dimensions.width) < 0.5);
    assert.ok(before.focus && before.caret >= before.visibleFrom && before.caret < before.visibleFrom + before.height);
    const { message } = await fixture.control({ method: 'reply_above_composer' });
    const arrival = page.locator(`#messages .message-card[data-id="${message}"]`);
    await arrival.waitFor();
    await tick(page);
    const after = await measure();
    const arrivalTop = await arrival.evaluate(node => node.getBoundingClientRect().top);
    await page.keyboard.type('!');
    await tick(page);
    const typed = await measure();
    const move = Math.max(Math.abs(after.caret - before.caret), Math.abs(typed.caret - before.caret));
    return { before, after, typed, arrivalTop, move,
      passed: move < 1 && arrivalTop < after.caret && after.focus && typed.focus &&
        after.height === before.height && typed.height === before.height &&
        JSON.stringify(after.selection) === JSON.stringify(before.selection) &&
        after.words === draft && typed.words === draft + '!' };
  } finally {
    await page.setViewportSize(dimensions);
  }
}

let browser;
try {
  const { origin, root, notebook } = await fixture.control({ method: 'ready' });
  const today = '/?topic=t1';
  const agentCard = page => page.locator('#team-page [data-team-actor=agent-a]');
  const waitForCardContent = async page => {
    const card = agentCard(page);
    await card.scrollIntoViewIfNeeded();
    await card.locator('.agent-card-topic-link').getByText(/Prepare the next build a4428c45/).waitFor();
    await card.locator('.agent-output-grid .file-tile').nth(2).waitFor();
  };
  const agentCards = async page => {
    await page.locator('#topic-team-link').tap();
    await waitForCardContent(page);
  };
  const surfaces = [
    ['feed', '/?topic=build-topic', '#messages .message-card'],
    // The reader's open Ask can fold the first message under this cover.
    ['Today', today, `#messages [data-stack="${root}"] .dossier-cover`, async page => {
      await page.getByRole('heading', { name: 'Today', exact: true }).waitFor();
      await page.locator('#things-open').waitFor();
      await page.locator('#rail-open').waitFor();
      await page.locator('#page-notices .notice:not([hidden])').first().waitFor();
      await page.evaluate(() => window.scrollTo(0, 0));
    }],
    ['dossier cover', today + '&message=' + root + '&land=dossier', '#messages .dossier-cover'],
    ['File to wiki sheet', async () => {
      await fixture.control({ method: 'prepare_wiki_filing' });
      return today + '&message=' + root + '&land=dossier';
    }, '#messages .dossier-cover', async page => {
      const menu = page.locator(`#messages [data-stack="${root}"] > .stack-tools > [data-tool="menu"]`);
      await menu.scrollIntoViewIfNeeded();
      await menu.evaluate(node => node.click());
      await page.getByRole('menuitem', { name: 'File to wiki…', exact: true }).tap();
      await page.locator('.wiki-filing[open] .wiki-filing-fact').waitFor();
    }],
    ['New wiki sheet', today, '#topic-title', async page => {
      await page.getByRole('tab', { name: /^Knowledge/ }).tap();
      const newWiki = page.getByRole('button', { name: 'New wiki', exact: true });
      await newWiki.tap();
      const sheet = page.getByRole('dialog', { name: 'New wiki' });
      await sheet.getByRole('radio', { name: /Learns a subject/ }).check();
      await sheet.getByLabel('Question 1', { exact: true }).fill('What do we already know about the subject?');
    }],
    ['Agents grid', today, '#topic-team-link', agentCards],
    ['Agent Day', today, '#topic-team-link', async page => {
      await agentCards(page);
      await agentCard(page).locator('.person-pill button').tap();
      await page.locator('[data-agent-view=agent-a] .agent-output-grid .file-tile').first().waitFor();
    }],
    ['Person page', '/?person=layout-reader', '.person-message:enabled'],
    ['Team page', '/?team=w1', '#team-page [data-team-actor=agent-a]', waitForCardContent],
    ['Pipeline & pages', today, '#things-open', async page => {
      await page.locator('#things-open').tap();
      await page.locator('#things').waitFor();
      await page.locator('#things .things-sec').first().waitFor();
    }],
    ['Health', '/?health', '#health-page'],
    ['Notebook', '/?cards=' + notebook + '&view=text', '#deck-page .notebook-text-panel'],
    ['pop-up sheet', '/?team=w1', '#team-page [data-team-actor=agent-a]', async page => {
      await page.locator('#team-page [data-team-actor=agent-a] [data-team-action=deliveries]').tap();
      const sheet = page.locator('.team-sheet[open]');
      await sheet.locator('.team-sheet-list li').first().waitFor();
      const more = sheet.getByRole('button', { name: 'More', exact: true });
      if (await more.isVisible()) await more.tap();
      await page.waitForFunction(() => {
        const list = document.querySelector('.team-sheet[open]');
        return list?.scrollHeight > list?.clientHeight + 50;
      });
    }],
    ['composer with attachment', today, '#things-open', async page => {
      await page.locator('#things-open').tap();
      await page.locator('#things [data-key=dossiers] #new-message').tap();
      const composer = page.locator('#new-message-sheet[open]');
      await composer.getByRole('button', { name: 'Add to this message', exact: true }).tap();
      const selection = page.waitForEvent('filechooser');
      await composer.getByRole('button', { name: 'Add file', exact: true }).tap();
      await (await selection).setFiles({ name: 'phone-width-fixture.png', mimeType: 'image/png', buffer: png });
      await composer.locator('.image-open').filter({ hasText: / · Ready$/ }).waitFor();
    }],
    ['inline composer above the keyboard', async () => {
      const { topic } = await fixture.control({ method: 'prepare_composer' });
      return '/?topic=' + topic;
    }, '#inline-writing-body', checkKeyboardArrival],
  ];
  expectedCount = surfaces.length;
  browser = await webkit.launch();
  const context = await browser.newContext({ viewport: dimensions, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
    colorScheme: 'light', reducedMotion: 'reduce' });
  try {
    for (const [name, url, visible, action] of surfaces.filter(([name]) => !selection || selection.test(name))) {
      const page = await context.newPage();
      page.setDefaultTimeout(7000);
      const waitForRequests = action === checkKeyboardArrival ? watchComposerRequests(page) : null;
      const row = { name, errors: [] };
      results.push(row);
      page.on('pageerror', error => row.errors.push(error.message));
      try {
        await page.goto(origin + (typeof url === 'function' ? await url() : url));
        await page.locator('body[data-ready=true]').waitFor();
        await page.locator(visible).first().waitFor();
        row.keyboardArrival = await action?.(page, waitForRequests);
        await tick(page);
        row.normal = await page.evaluate(geometry, { width: dimensions.width, guard });
        await page.evaluate(name => document.documentElement.removeAttribute(name), guard);
        await tick(page);
        row.unguarded = await page.evaluate(geometry, { width: dimensions.width, guard });
        if (row.normal.guard) {
          await page.evaluate(name => document.documentElement.setAttribute(name, ''), guard);
          await tick(page);
        }
        if (name === 'feed') {
          row.table = await checkLocalScroll(page.locator('#messages .md-table-wrap').first());
          row.code = await checkLocalScroll(page.locator('#messages .md-pre').first());
        }
        if (name === 'Agents grid') row.outputs = await checkLocalScroll(agentCard(page).locator('.agent-output-grid'));
        if (name === 'pop-up sheet') row.sticky = await checkStickyHeader(page.locator('.team-sheet[open]'));
        if (name === 'Today') row.todayControls = await checkTodayControls(page, root);
        if (row.normal.guard && ['Today', 'Agents grid', 'dossier cover'].includes(name)) {
          row.pagePan = await page.evaluate(() => {
            window.scrollTo({ left: 90, top: window.scrollY, behavior: 'instant' });
            const left = window.scrollX;
            window.scrollTo({ left: 0, top: window.scrollY, behavior: 'instant' });
            return { left, passed: left === 0 };
          });
        }
        const drawerLocked = name === 'Pipeline & pages' && row.normal.bodyOverflowY === 'hidden';
        const guardWorks = row.normal.guard && row.normal.pageOverflow === 'clip' &&
          (row.normal.bodyOverflow === 'clip' || drawerLocked && row.normal.bodyOverflow === 'hidden');
        const details = [row.table, row.code, row.outputs, row.sticky, row.pagePan, row.todayControls, row.keyboardArrival].filter(Boolean);
        row.passed = !row.unguarded.guard && fits(row.unguarded) && fits(row.normal) && (guardWorks || control) &&
          details.every(check => check.passed) && row.errors.length === 0;
        console.log(`${row.passed ? 'PASS' : 'FAIL'} ${name}: ${describe(row.unguarded)}`);
        if (!row.passed) {
          for (const scroller of row.unguarded.sidewaysScrollers) {
            console.log(`  ${scroller.selector} scrolls sideways: ${scroller.scrollWidth}px in ${scroller.clientWidth}px · ${scroller.words}`);
          }
          for (const edge of row.unguarded.beyond) console.log(`  ${edge.selector} → ${edge.right}px · ${edge.words}`);
          for (const [label, check] of [['table', row.table], ['code', row.code], ['outputs', row.outputs], ['sticky', row.sticky],
            ['page pan', row.pagePan], ['Today controls', row.todayControls], ['keyboard arrival', row.keyboardArrival]]) {
            if (check && !check.passed) console.log(`  ${label}: ${JSON.stringify(check)}`);
          }
          if (!guardWorks && !control) console.log(`  guard: ${row.normal.guard} · html ${row.normal.pageOverflow} · body ${row.normal.bodyOverflow}`);
          for (const error of row.errors) console.log('  page error: ' + error);
        }
        await page.screenshot({ path: join(output, name.replace(/[^a-z0-9]+/gi, '-').toLowerCase() + '.png') });
      } catch (error) {
        row.failure = error.message;
        console.log(`FAIL ${name}: ${error.message}`);
        await page.screenshot({ path: join(output, 'failed-' + name.replace(/[^a-z0-9]+/gi, '-') + '.png') }).catch(() => {});
      } finally {
        await page.close();
      }
    }
  } finally {
    await context.close();
  }
} finally {
  await browser?.close();
  child.stdin.end();
  const fixtureExit = await fixture.exit;
  await writeFile(join(output, 'result.json'), JSON.stringify({ dimensions, results, fixtureExit }, null, 2) + '\n');
  assert.equal(fixtureExit.code, 0, fixture.errors());
}
if (!selection) assert.equal(results.length, expectedCount, 'The complete run must measure every configured surface.');
assert.ok(results.length && results.every(row => row.passed), 'See the phone-width report on stdout.');
