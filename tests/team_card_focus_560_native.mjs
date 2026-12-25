import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.AIM_CHROME, headless: true });
const results = [];

async function setup(page, { retryEmpty = false, pdfHistory = false, longHistory = false } = {}) {
  await page.route('http://team-card-focus.test/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') {
      await route.fulfill({ contentType: 'text/html', body:
        '<!doctype html><link rel="stylesheet" href="/aim.css"><link rel="stylesheet" href="/team-page.css">' +
        '<body data-team-page><main id="team"><div id="grid" class="team-grid"></div></main><button id="outside">Outside Team</button></body>' });
    } else if (/^\/[\w.-]+\.(?:m?js|css)$/.test(path)) {
      await route.fulfill({ path: fileURLToPath(new URL('../web/' + path.slice(1), import.meta.url)),
        contentType: path.endsWith('.css') ? 'text/css' : 'text/javascript' });
    } else await route.fulfill({ status: 404 });
  });
  await page.clock.setFixedTime(new Date('2026-12-13T18:00:00Z'));
  await page.goto('http://team-card-focus.test/');
  await page.evaluate(async ({ retryEmpty, pdfHistory, longHistory }) => {
    const { TeamCardViews } = await import('/team-agent-cards.js');
    const { TeamPage } = await import('/team-page.mjs');
    const host = document.querySelector('#team');
    const actor = 'fixture-agent';
    const first = { topic_id: 'one', title: 'First topic', post: { id: 'm-one', opening: 'Original preview' } };
    const second = { topic_id: 'two', title: 'Second topic', post: { id: 'm-two' } };
    const file = { kind: 'file', title: 'First file', topic_id: 'one', source_ref: { kind: 'message', id: 'm-one' },
      attachment: { id: 'file-one', content_type: 'text/plain' } };
    const otherFile = { ...file, title: 'Second file', attachment: { ...file.attachment, id: 'file-two',
      ...(pdfHistory && { content_type: 'application/pdf' }) } };
    const topics = { actor_id: actor, topics: [first, second] };
    const outputs = { actor_id: actor, outputs: [file, otherFile] };
    const requests = {};
    const read = async name => {
      requests[name] = (requests[name] || 0) + 1;
      if (longHistory && name === 'workspace_team_card_topics') {
        return { items: Array.from({ length: 48 }, (_, index) => ({
          topic_id: `topic-${index}`, title: `Topic ${index}`,
          work: { observed: true, seen_ms: Date.now(), by: actor },
        })), next_cursor: null };
      }
      if (longHistory && name === 'workspace_team_card_output_history') {
        return { outputs: Array.from({ length: 48 }, (_, index) => ({
          ...file, title: `File ${index}`, attachment: { ...file.attachment, id: `file-${index}` },
        })), next_cursor: null };
      }
      if (name === 'workspace_team_card_output_history' && retryEmpty) {
        if (requests[name] === 1) throw Error('The first output read failed.');
        return { outputs: [], next_cursor: null };
      }
      if (name === 'workspace_team_card_topics' || name === 'workspace_team_card_output_history') {
        const isTopics = name === 'workspace_team_card_topics';
        const data = isTopics ? { items: [first] } : { outputs: [file] };
        if (requests[name] === 1) return { ...data, next_cursor: { token: 'page-two' } };
        await new Promise(resolve => { window.finishPage = resolve; });
        return { ...(isTopics ? { items: [second] } : { outputs: [otherFile] }), next_cursor: null };
      }
      return { items: [] };
    };
    let allowPdf = false;
    const openPdf = pdfHistory ? () => {
      if (!allowPdf) throw Error('The PDF preview could not open.');
      window.open('about:blank', '_blank');
    } : undefined;
    const cards = new TeamCardViews({ host, workspace: 'fixture', reader: 'reader', read, openPdf });
    cards.observer.disconnect();
    cards.calendar.today = '2026-12-13';
    cards.calendar.recordsBegin = '2026-11-22';
    cards.cache.set(actor, { value: topics });
    cards.outputs.cache.set(actor, outputs);
    const member = { actor_id: actor, kind: 'hosted', name: 'Builder' };
    const state = Object.assign(Object.create(TeamPage.prototype), {
      doc: document, grid: document.querySelector('#grid'), cards, answer: { owner_id: 'reader', items: [member] }, buttons: new Map(),
      filterBar: document.createElement('div'), createdHere: [], send: () => {}, current: () => true,
      filter: { id: 'everyone' }, retiredPage: { next: null }, note: document.createElement('p'),
      moreRetired: document.createElement('button'), filterButtons: Array.from({ length: 4 }, () => document.createElement('button')),
      paintFilters() {}, canEdit: () => false, color: () => '',
    });
    state.paint();
    window.fixture = {
      requests,
      allowPdf() { allowPdf = true; },
      refreshHeader() {
        state.answer.items = [{ ...member, now: { state: 'working' } }];
        state.paint();
      },
      paintTopics(items) { cards.paintTopics(cards.nodes.get(actor), { ...topics, topics: items }); },
      paintOutputs(items) { cards.outputs.paint(cards.outputs.views.get(actor), { ...outputs, outputs: items }); },
      first, second, file, otherFile,
    };
  }, { retryEmpty, pdfHistory, longHistory });
}

async function check(name, run, { width = 1280, ...options } = {}) {
  const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(4000);
  try {
    await setup(page, options);
    await run(page);
    await page.screenshot({ path: join(output, name + '.png') });
    results.push({ name, passed: true });
  } catch (error) {
    results.push({ name, passed: false, error: error.message });
  } finally {
    await page.close();
  }
}

const isFocused = locator => locator.evaluate(node => document.activeElement === node && node.isConnected);
const focus = async (page, name, next) => {
  await page.getByRole('link', { name, exact: true }).focus();
  await page.keyboard.press('Tab');
  const locator = page.getByRole('link', { name: next, exact: true });
  assert.ok(await isFocused(locator), 'Tab reaches ' + next);
  return locator;
};

async function checkScrolledHeader(page, { name, button, marker }) {
  const opener = page.getByRole('button', button);
  await opener.click();
  const dialog = page.getByRole('dialog', { name: `${name} · Builder`, exact: true });
  const close = dialog.getByRole('button', { name: 'Close', exact: true });
  const links = dialog.getByRole('link');
  await links.nth(16).focus();
  await page.keyboard.press('Tab');
  const focused = links.nth(17);
  assert.ok(await focused.evaluate(link => document.activeElement === link && link.matches(':focus-visible')));
  const header = dialog.locator('.team-sheet-header');
  const overlap = await focused.evaluate((link, marker) => {
    const sheet = link.closest('dialog');
    const header = sheet.querySelector('.team-sheet-header').getBoundingClientRect();
    const box = (marker ? link.querySelector(marker) : link).getBoundingClientRect();
    const height = header.height / 2;
    const distance = Math.round(box.top + box.height / 2 - header.top - height);
    return { top: header.top, x: box.left + box.width / 2, y: header.top + height, distance, scrollTop: sheet.scrollTop };
  }, marker);
  assert.ok(overlap.distance > 0, JSON.stringify(overlap));
  await page.mouse.move(overlap.x, overlap.y + 80);
  await page.mouse.wheel(0, overlap.distance);
  await page.waitForFunction(({ name, expected }) => {
    const sheet = [...document.querySelectorAll('dialog[open]')]
      .find(dialog => dialog.querySelector('h2')?.textContent === `${name} · Builder`);
    return Math.abs(sheet?.scrollTop - expected) <= 1;
  }, { name, expected: overlap.scrollTop + overlap.distance });

  const actual = await focused.evaluate((link, { marker, x, y }) => {
    const target = marker ? link.querySelector(marker) : link;
    const box = target.getBoundingClientRect();
    const hit = document.elementFromPoint(x, y);
    return {
      rowCrossesHeader: x > box.left && x < box.right && y > box.top && y < box.bottom,
      headerWins: Boolean(hit?.closest('.team-sheet-header')),
      hit: hit?.className,
    };
  }, { marker, x: overlap.x, y: overlap.y });
  assert.ok(actual.rowCrossesHeader, JSON.stringify(actual));
  assert.ok(actual.headerWins, `${name} header covers the focused row. ${JSON.stringify(actual)}`);
  assert.ok(await isFocused(focused), 'Scrolling leaves the row focused');
  assert.equal(await header.evaluate(node => getComputedStyle(node).borderBottomWidth), '1px');
  assert.equal(await header.evaluate(node => getComputedStyle(node).backgroundColor),
    await dialog.evaluate(node => getComputedStyle(node).backgroundColor));
  assert.ok(Math.abs((await header.boundingBox()).y - overlap.top) <= 1, 'The header stays at the scrollport top');
  await page.screenshot({ path: join(output, `${name.toLowerCase()}-header-${page.viewportSize().width}-scrolled.png`) });
  await close.click();
  await dialog.waitFor({ state: 'detached' });
  assert.ok(await isFocused(opener), 'Close returns focus to its opener');
}

try {
  for (const width of [390, 1280]) {
    await check(`topics-header-${width}`, page => checkScrolledHeader(page,
      { name: 'Topics', button: { name: 'All topics for Builder', exact: true }, marker: '.topic-work' }),
    { width, longHistory: true });
    await check(`outputs-header-${width}`, page => checkScrolledHeader(page,
      { name: 'Outputs', button: { name: 'All ›', exact: true }, marker: null }),
    { width, longHistory: true });
  }

  await check('topic-refresh', async page => {
    const first = page.locator('.agent-card-topic-link').first();
    const second = page.locator('.agent-card-topic-link').last();
    await first.focus();
    await page.keyboard.press('Tab');
    assert.ok(await isFocused(second), 'Tab reaches the second topic');
    await second.evaluate(node => { window.focusedLink = node; });
    await page.evaluate(() => fixture.paintTopics([fixture.second, { ...fixture.first, title: 'Edited first topic' }]));
    assert.ok(await page.evaluate(() => window.focusedLink.isConnected && document.activeElement === window.focusedLink),
      'Reordering topics keeps the same focused link');
    await page.evaluate(() => fixture.paintTopics([{ ...fixture.second, title: 'Updated second topic' }, fixture.first]));
    assert.equal(await page.evaluate(() => document.activeElement.matches('.agent-card-topic-link') ? document.activeElement.querySelector('.agent-card-topic-title')?.textContent : null),
      'Updated second topic');
    await page.locator('#outside').focus();
    await page.evaluate(() => fixture.paintTopics([fixture.first]));
    assert.ok(await isFocused(page.locator('#outside')), 'A background refresh leaves outside focus alone');
    await page.keyboard.press('Shift+Tab');
    assert.ok(await page.locator('#team').evaluate(node => node.contains(document.activeElement)));
  });

  await check('output-refresh', async page => {
    const second = await focus(page, 'First file', 'Second file');
    await second.evaluate(node => { window.focusedLink = node; });
    await page.evaluate(() => fixture.paintOutputs([fixture.otherFile, { ...fixture.file, title: 'Edited first file' }]));
    assert.ok(await page.evaluate(() => window.focusedLink.isConnected && document.activeElement === window.focusedLink),
      'Reordering outputs keeps the same focused link');
    await page.evaluate(() => fixture.paintOutputs([{ ...fixture.otherFile, title: 'Updated second file' }, fixture.file]));
    assert.ok(await isFocused(page.getByRole('link', { name: 'Updated second file' })));
    const all = page.locator('.agent-card-outputs').getByRole('button', { name: 'All ›' });
    await page.evaluate(() => fixture.paintOutputs([fixture.file]));
    assert.ok(await isFocused(all), 'Removing the focused file moves focus to Outputs All');
    await page.keyboard.press('Enter');
    const history = page.getByRole('dialog', { name: 'Outputs · Builder' });
    await history.waitFor();
    await page.keyboard.press('Escape');
    await page.locator('dialog.agent-card-output-sheet').waitFor({ state: 'detached' });
    assert.ok(await isFocused(all), 'Closing Outputs returns focus to Outputs All');

    await page.evaluate(() => fixture.paintOutputs([fixture.file, {
      kind: 'page', title: 'Notebook', source_ref: { kind: 'memory', id: 'notes', revision: 1 },
      owner_scope: { kind: 'workspace', id: 'fixture' },
    }]));
    await focus(page, 'First file', 'Notebook');
    await page.evaluate(() => fixture.paintOutputs([fixture.file]));
    assert.ok(await isFocused(all), 'Removing the focused Notebook moves focus to Outputs All');
  });

  await check('output-revisions', async page => {
    // The compact preview shows three tiles. Keep both covers in view when tabbing between them.
    await page.evaluate(() => {
      const page = { kind: 'page', title: 'Notebook', source_ref: { kind: 'memory', id: 'notes', revision: 1 },
        owner_scope: { kind: 'workspace', id: 'fixture' } };
      const payload = { kind: 'payload', title: 'First cover', source_ref: { kind: 'message', id: 'm-one' },
        cover_root_id: 'cover-one', topic_id: 'one', link: '/first' };
      const otherCover = { ...payload, title: 'Second cover', cover_root_id: 'cover-two', link: '/second' };
      Object.assign(fixture, { page, payload, otherCover });
      fixture.paintOutputs([fixture.file, page, otherCover]);
    });
    await focus(page, 'First file', 'Notebook');
    await page.evaluate(() => fixture.paintOutputs([
      { ...fixture.page, title: 'Revised Notebook', source_ref: { ...fixture.page.source_ref, revision: 2 } },
      fixture.otherCover, fixture.payload,
    ]));
    const notebook = page.getByRole('link', { name: 'Revised Notebook' });
    assert.ok(await isFocused(notebook), 'A revised Notebook keeps focus even when it moves');
    assert.match(await notebook.getAttribute('href'), /revision=2/);
    await focus(page, 'Second cover', 'First cover');
    await page.evaluate(() => fixture.paintOutputs([
      { ...fixture.payload, title: 'Updated first cover', link: '/updated' },
      fixture.page, fixture.otherCover,
    ]));
    const revised = page.getByRole('link', { name: 'Updated first cover' });
    assert.ok(await isFocused(revised), 'A cover stays focused when its label and link change');
    assert.match(await revised.getAttribute('href'), /\/updated$/);
    await page.evaluate(() => {
      const { cover_root_id: _first, ...payload } = fixture.payload;
      const { cover_root_id: _second, ...other } = fixture.otherCover;
      fixture.paintOutputs([fixture.file, { ...payload, title: 'Cover at the byte limit', link: '/updated' }, other]);
    });
    assert.ok(await isFocused(page.getByRole('link', { name: 'Cover at the byte limit' })),
      'Focus follows the same cover when a larger preview omits cover IDs');
    await page.evaluate(() => fixture.paintOutputs([
      fixture.page, { ...fixture.payload, title: 'Cover with its ID again', link: '/updated' }, fixture.otherCover,
    ]));
    assert.ok(await isFocused(page.getByRole('link', { name: 'Cover with its ID again' })),
      'Focus follows the same cover when a smaller preview restores cover IDs');
    await page.evaluate(() => {
      fixture.later = { ...fixture.payload, cover_root_id: 'cover-three', title: 'Later cover', link: '/later' };
      fixture.paintOutputs([fixture.otherCover, { ...fixture.payload, title: 'Cover with its ID again', link: '/updated' },
        fixture.later]);
    });
    await page.evaluate(() => {
      const { cover_root_id: _focused, ...focused } = fixture.payload;
      const { cover_root_id: _later, ...later } = fixture.later;
      fixture.paintOutputs([fixture.file, { ...focused, title: 'Same destination', link: '/updated' }, later]);
    });
    assert.ok(await isFocused(page.getByRole('link', { name: 'Same destination' })),
      'Removing a different cover does not move focus to the next cover from the same source');
  });

  await check('card-replacement', async page => {
    const second = await focus(page, 'First file', 'Second file');
    await second.evaluate(node => { window.previousLink = node; });
    await page.evaluate(() => fixture.refreshHeader());
    assert.equal(await page.evaluate(() => window.previousLink.isConnected), true,
      'Changing member state keeps the output link mounted');
    assert.ok(await isFocused(page.getByRole('link', { name: 'Second file' })),
      'The retained card keeps focus on the same output');
  });

  await check('card-arrival-focus', async page => {
    const card = page.locator('.team-agent-card');
    await card.evaluate(node => { node.tabIndex = -1; node.focus(); window.previousCard = node; });
    await page.evaluate(() => fixture.refreshHeader());
    assert.equal(await page.evaluate(() => window.previousCard.isConnected), true);
    assert.ok(await isFocused(card), 'A focused deep-linked card keeps focus when the member state changes');
    await page.keyboard.press('Tab');
    assert.ok(await isFocused(page.getByRole('button', { name: 'Builder', exact: true })));
    await page.keyboard.press('Tab');
    assert.ok(await isFocused(page.getByRole('button', { name: 'Setup for Builder', exact: true })));
  });

  await check('calendar-boundaries', async page => {
    const previous = page.getByRole('button', { name: 'Previous two weeks' });
    const today = page.getByRole('button', { name: 'Today', exact: true });
    const next = page.getByRole('button', { name: 'Next two weeks' });
    await previous.focus();
    await page.keyboard.press('Enter');
    assert.equal(await previous.getAttribute('aria-disabled'), 'true');
    assert.ok(await isFocused(previous), 'Previous keeps focus at the earliest range');
    await page.keyboard.press('Tab');
    assert.ok(await isFocused(today));
    await page.keyboard.press('Space');
    assert.equal(await today.getAttribute('aria-disabled'), 'true');
    assert.ok(await isFocused(today), 'Today keeps focus after returning to the current range');
    const range = await page.locator('[data-agent-card-section=calendar] .agent-calendar-range').textContent();
    await page.keyboard.press('Tab');
    assert.ok(await isFocused(next));
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('[data-agent-card-section=calendar] .agent-calendar-range').textContent(), range);
    await previous.press('Enter');
    await next.press('Enter');
    assert.ok(await isFocused(next), 'Next keeps focus after reaching the current range');
  });

  for (const { name, section, opener, label, view, pointer } of [
    { name: 'earlier-topics', section: '.agent-card-topics', opener: 'All topics for Builder', label: 'Earlier topics', view: 'workspace_team_card_topics' },
    { name: 'more-outputs', section: '.agent-card-outputs', opener: 'All ›', label: 'More', view: 'workspace_team_card_output_history' },
    { name: 'more-outputs-pointer', section: '.agent-card-outputs', opener: 'All ›', label: 'More', view: 'workspace_team_card_output_history', pointer: true },
  ]) {
    await check(name, async page => {
      await page.locator(section).getByRole('button', { name: opener, exact: true }).press('Enter');
      const dialog = page.getByRole('dialog');
      const more = dialog.getByRole('button', { name: label });
      const status = dialog.getByRole('status');
      const outputs = view === 'workspace_team_card_output_history';
      const activate = async () => {
        if (!pointer) return page.keyboard.press('Enter');
        await more.scrollIntoViewIfNeeded();
        const { x, y, width, height } = await more.boundingBox();
        await page.mouse.click(x + width / 2, y + height / 2);
      };
      await more.waitFor();
      if (outputs) {
        assert.equal(await status.textContent(), '');
        assert.equal(await more.getAttribute('aria-disabled'), 'false');
      }
      await more.focus();
      if (pointer) await activate();
      else await page.keyboard.press('Space');
      await page.waitForFunction(() => typeof window.finishPage === 'function');
      assert.ok(await isFocused(more), 'The paging button stays focused while reading');
      assert.equal(await more.getAttribute('aria-disabled'), 'true');
      await activate();
      assert.equal(await page.evaluate(view => fixture.requests[view], view), 2);
      await page.evaluate(() => finishPage());
      await dialog.getByRole('link', { name: outputs ? 'Second file' : 'Second topic' }).waitFor();
      assert.ok(await isFocused(more), 'The paging button stays focused on the final page');
      assert.equal(await more.getAttribute('aria-disabled'), 'true');
      if (outputs) assert.equal(await status.textContent(), 'No more outputs');
      await activate();
      assert.equal(await page.evaluate(view => fixture.requests[view], view), 2);
      if (outputs) assert.equal(await status.textContent(), 'No more outputs');
    });
  }

  await check('empty-outputs-retry', async page => {
    await page.locator('.agent-card-outputs').getByRole('button', { name: 'All ›', exact: true }).press('Enter');
    const dialog = page.getByRole('dialog');
    const retry = dialog.getByRole('button', { name: 'Retry', exact: true });
    const status = dialog.getByRole('status');
    await retry.waitFor();
    assert.equal(await status.textContent(), 'Outputs could not be read.');
    await retry.focus();
    await page.keyboard.press('Enter');
    const more = dialog.getByRole('button', { name: 'More', exact: true });
    await more.waitFor();
    assert.ok(await isFocused(more), 'Retry keeps focus on the same control');
    assert.equal(await more.getAttribute('aria-disabled'), 'true');
    assert.equal(await status.textContent(), 'No outputs recorded');
    await page.keyboard.press('Space');
    assert.equal(await page.evaluate(() => fixture.requests.workspace_team_card_output_history), 2);
    assert.equal(await status.textContent(), 'No outputs recorded');
  }, { retryEmpty: true });

  await check('exhausted-outputs-pdf', async page => {
    await page.locator('.agent-card-outputs').getByRole('button', { name: 'All ›', exact: true }).press('Enter');
    const dialog = page.getByRole('dialog');
    const more = dialog.getByRole('button', { name: 'More', exact: true });
    const status = dialog.getByRole('status');
    await more.press('Enter');
    await page.waitForFunction(() => typeof window.finishPage === 'function');
    await page.evaluate(() => finishPage());
    const pdf = dialog.getByRole('link', { name: 'Second file' });
    await pdf.waitFor();
    assert.equal(await status.textContent(), 'No more outputs');
    assert.equal(await more.getAttribute('aria-disabled'), 'true');

    await pdf.click();
    assert.equal(await status.textContent(), 'The PDF preview could not open.');
    await page.evaluate(() => fixture.allowPdf());
    const opened = page.waitForEvent('popup');
    await pdf.click();
    await (await opened).close();
    assert.equal(await status.textContent(), 'No more outputs');
    await more.press('Enter');
    assert.equal(await page.evaluate(() => fixture.requests.workspace_team_card_output_history), 2);
  }, { pdfHistory: true });
} finally {
  await browser.close();
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
}

for (const result of results) console.log(JSON.stringify(result));
if (results.some(result => !result.passed)) process.exitCode = 1;
