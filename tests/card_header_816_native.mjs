// Native browser checks for item 816 at 1280 (Chromium light & dark), 390 (WebKit phone light & dark),
// and 320 (folded hover bar ⋯ order), verifying:
// 1. Pressed ↻ places the request line left-aligned under the name row with waiting dots inline before it and 0 overlap.
// 2. Agent edit renders "· revised <time> ✓ ☆ Changes" with an actual rendered space before the time, and the
//    "Builder updated this message · …" line left-aligned under the name row (exercised twice in a row).
// 3. At 1280 (and 390) with 📁 visible in the hover bar, the bar's ⋯ menu omits "Keep in Open dossiers" (while
//    right-click / dossier menu keeps it); at 320, ⋯ starts with "Ask for update", then "Keep in Open dossiers".
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [out] = process.argv.slice(2);
assert.ok(out, 'Pass an output directory');
await mkdir(out, { recursive: true });

const report = { cells: [], narrow320: null };

for (const [device, width, scheme] of [
  ['1280-light', 1280, 'light'],
  ['1280-dark', 1280, 'dark'],
  ['390-light', 390, 'light'],
  ['390-dark', 390, 'dark'],
]) {
  const touch = width === 390;
  const browser = await (touch ? webkit.launch() : chromium.launch({ executablePath: process.env.AIM_CHROME }));
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
  const fixture = fixtureControl(child);
  try {
    const { origin } = await fixture.control({ method: 'ready' });
    const { topic, agent } = await fixture.control({ method: 'message-update-hover' });
    const page = await browser.newPage({
      viewport: { width, height: 900 },
      hasTouch: touch,
      colorScheme: scheme,
      reducedMotion: 'reduce',
    });
    const pageErrors = [];
    page.on('pageerror', e => pageErrors.push(e.message));
    page.setDefaultTimeout(12000);

    await page.goto(`${origin}/?topic=${topic}`);
    await page.locator('body[data-ready=true]').waitFor();

    const bar = page.locator('.message-bar');
    const agentCard = page.locator(`#messages .message-card[data-id="${agent}"]`);
    const updateBtn = bar.getByRole('button', { name: 'Ask for update' });
    const keepBtn = bar.getByRole('button', { name: 'Keep in Open dossiers' });
    const moreBtn = bar.getByRole('button', { name: 'More for this message' });

    const lightAgent = async () => {
      const lit = agentCard.and(page.locator('.lit'));
      const preview = agentCard.locator('.message-preview');
      if (touch) {
        if (!(await lit.isVisible() && await bar.isVisible())) await preview.tap();
      } else {
        await preview.hover();
      }
      await bar.waitFor({ state: 'visible' });
      await lit.waitFor();
    };

    await lightAgent();
    await updateBtn.waitFor({ state: 'visible' });
    await keepBtn.waitFor({ state: 'visible' });

    // Check 3a: With 📁 visible in the hover bar, the bar's ⋯ menu has NO "Keep in Open dossiers" and NO "Ask for update".
    if (touch) await moreBtn.tap();
    else await moreBtn.click();
    const menu = page.locator('.message-menu-list');
    await menu.waitFor({ state: 'visible' });
    const barMenuLabels = await menu.locator('button[data-menu-key]').evaluateAll(nodes =>
      nodes.map(n => n.dataset.menuLabel ?? n.textContent.trim()));
    assert.equal(barMenuLabels.includes('Keep in Open dossiers'), false,
      `${device}: hover bar ⋯ must not duplicate Keep in Open dossiers (${barMenuLabels})`);
    assert.equal(barMenuLabels.includes('Ask for update'), false,
      `${device}: hover bar ⋯ must not duplicate Ask for update (${barMenuLabels})`);
    if (device === '1280-light') await page.screenshot({ path: join(out, `${device}-more-menu.png`) });
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });

    // On desktop, right-clicking the card directly (not via the hover bar's ⋯) still offers Keep in Open dossiers.
    if (!touch && scheme === 'light') {
      await agentCard.locator('.message-preview').click({ button: 'right' });
      await menu.waitFor({ state: 'visible' });
      const contextLabels = await menu.locator('button[data-menu-key]').evaluateAll(nodes =>
        nodes.map(n => n.dataset.menuLabel ?? n.textContent.trim()));
      assert.equal(contextLabels.includes('Keep in Open dossiers'), true,
        'right-click context menu keeps Keep in Open dossiers');
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'hidden' });
    }

    // Exercise ↻ -> pending line -> agent edit -> revised header & updated line TWICE in a row (revisions 1->2 and 2->3).
    let pendingMetrics = null;
    let updatedMetrics = null;
    for (let revision = 1; revision <= 2; revision++) {
      await lightAgent();
      if (touch) await updateBtn.tap();
      else await updateBtn.click();

      const reqLine = agentCard.locator('.refresh-request-line');
      await reqLine.getByText('Tony asked Builder to update this message', { exact: false }).waitFor();

      // Check 1: Request line is left-aligned under the name row, with waiting dots inline before it and zero overlap.
      pendingMetrics = await agentCard.evaluate(card => {
        const author = card.querySelector(':scope > .message-author');
        const authorRect = author.getBoundingClientRect();
        const name = author.querySelector('.author-name');
        const nameRange = document.createRange();
        nameRange.selectNodeContents(name);
        const nameTextRect = nameRange.getBoundingClientRect();
        const starRect = author.querySelector('.card-star').getBoundingClientRect();
        const update = author.querySelector(':scope > .message-update');
        const updateRect = update.getBoundingClientRect();
        const dots = update.querySelector('.message-update-activity');
        const dotsRect = dots.getBoundingClientRect();
        const line = update.querySelector('.refresh-request-line');
        const lineRect = line.getBoundingClientRect();
        const lineRange = document.createRange();
        lineRange.selectNodeContents(line);
        const firstLineRect = Array.from(lineRange.getClientRects())[0];
        return {
          authorLeft: authorRect.left,
          nameTextLeft: nameTextRect.left,
          nameBottom: name.getBoundingClientRect().bottom,
          starBottom: starRect.bottom,
          updateLeft: updateRect.left,
          updateTop: updateRect.top,
          dotsLeft: dotsRect.left,
          dotsRight: dotsRect.right,
          dotsTop: dotsRect.top,
          dotsBottom: dotsRect.bottom,
          lineLeft: lineRect.left,
          lineTop: lineRect.top,
          firstLineCenterY: (firstLineRect.top + firstLineRect.bottom) / 2,
          dotsCenterY: (dotsRect.top + dotsRect.bottom) / 2,
        };
      });

      assert.ok(Math.abs(pendingMetrics.updateLeft - pendingMetrics.authorLeft) <= 2,
        `${device}: .message-update starts at card left content edge (${pendingMetrics.updateLeft} vs ${pendingMetrics.authorLeft})`);
      assert.ok(Math.abs(pendingMetrics.dotsLeft - pendingMetrics.authorLeft) <= 2,
        `${device}: waiting dots start at card left content edge (${pendingMetrics.dotsLeft} vs ${pendingMetrics.authorLeft})`);
      assert.ok(pendingMetrics.updateTop >= pendingMetrics.nameBottom - 1,
        `${device}: request row sits under name row (${pendingMetrics.updateTop} >= ${pendingMetrics.nameBottom})`);
      assert.ok(pendingMetrics.dotsRight <= pendingMetrics.lineLeft + 1.5,
        `${device}: dots sit inline to the left of request words (${pendingMetrics.dotsRight} <= ${pendingMetrics.lineLeft})`);
      assert.ok(Math.abs(pendingMetrics.dotsCenterY - pendingMetrics.firstLineCenterY) <= 6,
        `${device}: dots align vertically inline with request words (${pendingMetrics.dotsCenterY} vs ${pendingMetrics.firstLineCenterY})`);

      if (revision === 1) {
        // Move pointer off card on desktop so screenshot shows resting header cleanly too, or capture lit card.
        await page.screenshot({ path: join(out, `${device}-pending.png`) });
      }

      // Agent edits the message -> check "· revised 5:19 PM ✓ ☆ Changes" space & updated line alignment.
      const body = revision === 1
        ? 'The workshop opening is confirmed for Friday morning.'
        : 'Deliver the signed workshop schedule on Thursday afternoon.';
      const edit = await fixture.control({ method: 'message-update-hover-edit', message_id: agent, revision, body });
      assert.equal(edit.revision, revision + 1);
      await reqLine.getByText('Builder updated this message', { exact: false }).waitFor({ timeout: 15000 });
      await agentCard.locator('.message-edited time').waitFor({ timeout: 15000 });
      await lightAgent();

      updatedMetrics = await agentCard.evaluate(card => {
        const author = card.querySelector(':scope > .message-author');
        const authorRect = author.getBoundingClientRect();
        const edited = author.querySelector('.message-edited');
        const revisedTime = edited.querySelector('time');
        const toggle = edited.querySelector('.message-changes-toggle');
        const star = author.querySelector('.card-star');
        const historyBtn = author.querySelector('.message-edit-history-button');
        const update = author.querySelector(':scope > .message-update');
        const line = update.querySelector('.refresh-request-line');

        // Measure exact rendered pixel gap between the word "revised" and <time>.
        const textNode = edited.querySelector('span')?.firstChild;
        const wordRange = document.createRange();
        const raw = textNode?.textContent ?? '';
        const idx = raw.indexOf('revised');
        wordRange.setStart(textNode, idx);
        wordRange.setEnd(textNode, idx + 'revised'.length);
        const wordRect = wordRange.getBoundingClientRect();
        const timeRect = revisedTime.getBoundingClientRect();

        const tailWords = [
          edited.textContent.replace(/\u00a0/g, ' ').trim(),
          star?.textContent.trim(),
          historyBtn?.textContent.trim(),
        ].filter(Boolean).join(' ');

        const firstRowBottom = Math.max(
          author.querySelector('.author-name').getBoundingClientRect().bottom,
          edited.getBoundingClientRect().bottom,
          star.getBoundingClientRect().bottom,
          historyBtn ? historyBtn.getBoundingClientRect().bottom : 0,
        );
        const lineRect = line.getBoundingClientRect();

        return {
          editedText: edited.textContent.replace(/\u00a0/g, ' '),
          tailWords,
          revisedToTimeGapPx: Number((timeRect.left - wordRect.right).toFixed(2)),
          hasToggle: Boolean(toggle),
          hasStar: Boolean(star),
          hasChanges: historyBtn?.textContent.trim() === 'Changes',
          authorLeft: authorRect.left,
          lineLeft: lineRect.left,
          lineTop: lineRect.top,
          firstRowBottom,
        };
      });

      assert.match(updatedMetrics.editedText, /^· revised \d{1,2}:\d{2}\s?[AP]M ✓$/,
        `${device}: revised text preserves space before time (${JSON.stringify(updatedMetrics.editedText)})`);
      assert.ok(updatedMetrics.revisedToTimeGapPx >= 2,
        `${device}: rendered pixel space between "revised" and time is >= 2px (got ${updatedMetrics.revisedToTimeGapPx}px)`);
      assert.equal(updatedMetrics.hasToggle, true);
      assert.equal(updatedMetrics.hasStar, true);
      assert.equal(updatedMetrics.hasChanges, true);
      assert.match(updatedMetrics.tailWords, /^· revised .+ ✓ ☆ Changes$/);
      assert.ok(Math.abs(updatedMetrics.lineLeft - updatedMetrics.authorLeft) <= 2,
        `${device}: updated line starts at card left content edge (${updatedMetrics.lineLeft} vs ${updatedMetrics.authorLeft})`);
      assert.ok(updatedMetrics.lineTop >= updatedMetrics.firstRowBottom - 1,
        `${device}: updated line sits below the first header row without overlap (${updatedMetrics.lineTop} >= ${updatedMetrics.firstRowBottom})`);

      if (revision === 2) {
        await page.screenshot({ path: join(out, `${device}-updated.png`) });
      }
    }

    // At 1280-light, check 320px narrow folded ⋯ order, then restore 1280px and verify popped-out .message-window-header
    // keeps .message-update hidden and .message-window-controls inside the window.
    if (device === '1280-light') {
      await page.setViewportSize({ width: 320, height: 900 });
      await lightAgent();
      await page.waitForFunction(() => {
        const b = document.querySelector('.message-bar');
        const acts = [...(b?.querySelectorAll('button') ?? [])].filter(x => !x.hidden).map(x => x.dataset.act);
        return acts.length === 3 && acts.join(',') === 'thumb,reply,more';
      });
      await moreBtn.click();
      await menu.waitFor({ state: 'visible' });
      const narrowLabels = await menu.locator('button[data-menu-key]').evaluateAll(nodes =>
        nodes.map(n => n.dataset.menuLabel ?? n.textContent.trim()));
      assert.deepEqual(narrowLabels.slice(0, 2), ['Ask for update', 'Keep in Open dossiers'],
        `320: ⋯ starts with Ask for update, then Keep in Open dossiers (${narrowLabels})`);
      assert.equal(narrowLabels.filter(l => l === 'Ask for update').length, 1);
      assert.equal(narrowLabels.filter(l => l === 'Keep in Open dossiers').length, 1);
      await page.screenshot({ path: join(out, '320-folded-more-menu.png') });
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'hidden' });
      report.narrow320 = { barButtons: ['thumb', 'reply', 'more'], topMenu: narrowLabels.slice(0, 4) };

      await page.setViewportSize({ width: 1280, height: 900 });
      await lightAgent();
      const popBtn = agentCard.locator('[data-card-tool="pop"]');
      if (await popBtn.count()) {
        await popBtn.click();
        const winPanel = page.locator('.message-window').first();
        await winPanel.waitFor({ state: 'visible' });
        const winHeaderOk = await winPanel.evaluate(panel => {
          const header = panel.querySelector('.message-window-header');
          const update = header?.querySelector('.message-update');
          const controls = header?.querySelector('.message-window-controls');
          const pRect = panel.getBoundingClientRect();
          const cRect = controls?.getBoundingClientRect();
          return {
            updateHidden: !update || getComputedStyle(update).display === 'none',
            controlsInside: Boolean(cRect && cRect.right <= pRect.right + 1 && cRect.left >= pRect.left),
          };
        });
        assert.deepEqual(winHeaderOk, { updateHidden: true, controlsInside: true },
          'popped-out window header hides .message-update and keeps controls inside window');
      }
    }

    assert.deepEqual(pageErrors, []);
    report.cells.push({ device, barMenuLabels, pendingMetrics, updatedMetrics });
  } finally {
    await browser.close();
    child.stdin.end();
    assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
  }
}

await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ cells: report.cells.length, narrow320: Boolean(report.narrow320), pass: true }));
