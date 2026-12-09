import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, mode, select = '.'] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
const reports = [];
try {
  for (const width of [288, 560]) for (const theme of ['light', 'dark']) {
    const label = [width, theme].join('-');
    if (!new RegExp(select).test(label)) continue;
    const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py', '--long-receipt-topic']);
    const fixture = fixtureControl(child);
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: theme });
    const result = { width, theme, checks: {}, pageErrors: [] };
    reports.push(result);
    try {
      if (theme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      const page = await context.newPage();
      page.on('pageerror', error => result.pageErrors.push(error.message));
      page.setDefaultTimeout(8000);
      const { origin } = await fixture.control({ method: 'ready' });
      const { message, cover, credited, url } = await fixture.control({ method: 'window-header-case' });
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      const card = page.locator('[data-window-agent-card]');
      const fold = async (panel, header) => {
        const before = await panel.getAttribute('data-folded');
        await header.click();
        return await panel.getAttribute('data-folded') !== before;
      };
      const drag = async (x, y, dx, dy) => {
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + dx, y + dy, { steps: 12 });
        await page.mouse.up();
      };
      const resize = async (panel, grip) => {
        const start = await panel.boundingBox();
        if (start.x > 550) {
          const anchor = await grip.boundingBox();
          await drag(anchor.x + anchor.width / 2, anchor.y + anchor.height / 2, 370 - start.x, 0);
        }
        const corner = await panel.locator('.message-window-resize').boundingBox();
        const current = await panel.boundingBox();
        await drag(corner.x + corner.width / 2, corner.y + corner.height / 2, width - current.width, 0);
        assert.ok(Math.abs((await panel.boundingBox()).width - width) <= 2);
      };
      const normalize = async panel => {
        if (await panel.getAttribute('data-folded') === 'true') await panel.locator('.message-window-title').click();
      };
      const open = async trigger => {
        await trigger.click();
        return await card.count() === 1;
      };

      const messageCard = page.locator(`.message-card[data-id="${message}"]`);
      await messageCard.locator(':scope > .message-author').hover();
      await page.getByRole('toolbar', { name: 'This message' }).getByRole('button', { name: 'Pop out message' }).click();
      const messagePanel = page.locator('.message-window[data-window-message]');
      await resize(messagePanel, messageCard.locator('.message-time'));
      let pill = messageCard.locator('.author-name');
      result.checks.messagePill = await open(pill);
      if (result.checks.messagePill) {
        await card.getByText(url, { exact: false }).first().waitFor();
        result.metrics = await card.evaluate(panel => {
          const source = panel.querySelector('.agent-card-wait-source');
          const link = source.querySelector('a') ?? source;
          const rects = document.createRange();
          rects.selectNodeContents(link);
          return { client: panel.clientWidth, scroll: panel.scrollWidth, overflowX: getComputedStyle(panel).overflowX,
            wrap: getComputedStyle(link).overflowWrap, lines: new Set([...rects.getClientRects()].map(rect => rect.top)).size };
        });
        result.checks.noSideways = result.metrics.overflowX === 'hidden' && result.metrics.scroll <= result.metrics.client + 1;
        result.checks.wrapsUrl = result.metrics.lines >= 2;
        await page.screenshot({ path: join(output, label + '-message-agent.png') });
        await page.keyboard.press('Escape');
        result.checks.escapeKeepsWindow = await card.count() === 0 && await messagePanel.count() === 1;
      }
      result.checks.timeFolds = await fold(messagePanel, messageCard.locator('.message-time'));
      const collapsedName = messagePanel.locator('.message-window-fold-agent');
      result.checks.foldedMessagePill = await collapsedName.count() === 1 && await open(collapsedName);
      if (await card.count()) await page.keyboard.press('Escape');
      await normalize(messagePanel);
      result.checks.messagePillAfterFold = await open(pill);
      if (await card.count()) await page.keyboard.press('Escape');
      const beforeMark = await pill.boundingBox();
      await page.mouse.move(beforeMark.x + beforeMark.width / 2, beforeMark.y + beforeMark.height / 2);
      await page.mouse.down();
      try {
        await fixture.control({ method: 'topic-author-mark', message, marked: true, revision: 0 });
        await messageCard.locator('.unread-mark').waitFor();
      } finally {
        await page.mouse.up();
      }
      result.checks.messagePillDuringRepaint = await card.count() === 1;
      if (await card.count()) await page.keyboard.press('Escape');
      await messagePanel.locator('.message-window-close').click();

      const delegated = page.locator(`.message-card[data-id="${credited}"]`);
      await delegated.locator(':scope > .message-author').hover();
      await page.getByRole('toolbar', { name: 'This message' }).getByRole('button', { name: 'Pop out message' }).click();
      const delegatedPanel = page.locator(`.message-window[data-window-message="${credited}"]`);
      const delegatedPill = delegated.locator('.author-name');
      result.checks.delegatedWriterPill = await open(delegatedPill);
      if (await card.count()) {
        result.checks.delegatedWriterName = await card.getAttribute('aria-label') === await delegatedPill.textContent();
        await page.keyboard.press('Escape');
      }
      result.checks.humanCreditStaysInert = await delegated.locator('.delegated-for').getAttribute('role') === null;
      await delegatedPanel.locator('.message-window-close').click();

      const source = page.locator(`#messages .reply-stack[data-dossier="${cover}"] > .dossier-cover`);
      await source.getByRole('button', { name: 'Pop out cover' }).press('Enter');
      const coverPanel = page.locator(`.message-window[data-window-cover="${cover}"]`);
      const coverHeader = coverPanel.locator('.cover-header-content');
      await resize(coverPanel, coverHeader.locator('.cover-nature'));
      pill = coverHeader.locator('.cover-keeper');
      result.checks.coverKeeperFits = await pill.evaluate(name => name.clientWidth > 0 &&
        name.scrollWidth <= name.clientWidth);
      result.checks.progressDashesFit = await coverHeader.locator('.cover-phase-bars').evaluate(bars =>
        bars.getBoundingClientRect().right <= bars.parentElement.getBoundingClientRect().right);
      result.checks.coverPill = await open(pill);
      result.checks.coverPillLeavesUnfolded = await coverPanel.getAttribute('data-folded') === 'false';
      if (await card.count()) await page.mouse.click(4, 4);
      await normalize(coverPanel);
      for (const [key, selector] of [['stageFolds', '.cover-nature'], ['dashesFold', '.cover-phase-bars'], ['statusFolds', '.cover-phase']]) {
        result.checks[key] = await fold(coverPanel, coverHeader.locator(selector));
        await normalize(coverPanel);
      }

      const outer = coverPanel.locator('.cover-header');
      const outerBounds = await outer.boundingBox();
      await page.mouse.click(outerBounds.x + 2, outerBounds.y + outerBounds.height / 2);
      result.checks.headerPaddingFolds = await coverPanel.getAttribute('data-folded') === 'true';
      const collapsedCoverName = coverPanel.locator('.message-window-fold-agent');
      result.checks.foldedCoverPill = await collapsedCoverName.count() === 1 && await collapsedCoverName.isVisible() &&
        await open(collapsedCoverName);
      if (await card.count()) await page.keyboard.press('Escape');
      await normalize(coverPanel);
      const body = await coverPanel.locator('.cover-stands').boundingBox();
      const top = await coverHeader.locator('.cover-nature').boundingBox();
      await drag(body.x + Math.min(body.width / 2, 130), body.y + 8, top.x - body.x - Math.min(body.width / 2, 130) + 8, top.y - body.y - 3);
      const selection = () => coverHeader.evaluate(header => {
        const value = getSelection();
        return { text: value?.toString(), touchesHeader: value?.rangeCount && !value.isCollapsed && value.getRangeAt(0).intersectsNode(header) };
      });
      result.dragSelection = await selection();
      result.checks.selectionDragKeepsUnfolded = Boolean(result.dragSelection.text) &&
        await coverPanel.getAttribute('data-folded') === 'false';
      if (!result.dragSelection.touchesHeader) {
        await coverHeader.evaluate(header => {
          const range = document.createRange();
          range.setStart(header.querySelector('.cover-nature').firstChild, 0);
          const body = header.closest('.dossier-cover').querySelector('.cover-stands');
          range.setEnd(body, body.childNodes.length);
          const value = getSelection();
          value.removeAllRanges();
          value.addRange(range);
        });
      }
      result.preClickSelection = await selection();
      result.checks.staleSelectionFolds = await fold(coverPanel, coverHeader.locator('.cover-nature'));
      result.checks.selectionClears = !(await selection()).text;
      await normalize(coverPanel);
      await fixture.control({ method: 'window-header-reply', root: cover });
      await coverPanel.getByText(/Newest: .*A newer note/).waitFor();
      result.checks.coverPillAfterReply = await open(pill);
      if (await card.count()) {
        await card.getByText(url, { exact: false }).first().waitFor();
        await page.screenshot({ path: join(output, label + '-cover-agent.png') });
        await page.keyboard.press('Escape');
      }
      const beforeDrag = await coverPanel.boundingBox();
      const nameBox = await pill.boundingBox();
      await drag(nameBox.x + nameBox.width / 2, nameBox.y + nameBox.height / 2, -36, 24);
      const afterDrag = await coverPanel.boundingBox();
      result.checks.coverPillDragMovesWindow = Math.abs(afterDrag.x - beforeDrag.x + 36) <= 2 &&
        Math.abs(afterDrag.y - beforeDrag.y - 24) <= 2 && await card.count() === 0;
      await coverPanel.locator('.message-window-close').click();
      const returned = source.locator('.cover-keeper');
      result.checks.inlineCoverKeeperRestored = await returned.getAttribute('role') === null && !(await open(returned));
    } catch (error) {
      result.error = error.stack;
    } finally {
      await context.close();
      child.stdin.end();
      result.fixture = await fixture.exit;
      result.fixtureErrors = fixture.errors();
    }
  }
} finally {
  await browser.close();
  await writeFile(join(output, 'report.json'), JSON.stringify(reports, null, 2) + '\n');
}
assert.equal(reports.some(report => report.error || report.pageErrors.length || report.fixture.code !== 0), false, JSON.stringify(reports));
if (mode !== 'baseline') {
  for (const result of reports) assert.ok(Object.values(result.checks).every(Boolean), JSON.stringify(result));
}
