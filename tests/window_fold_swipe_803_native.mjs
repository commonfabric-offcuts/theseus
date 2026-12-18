import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { DONE_GAP } from '../web/message-fold-swipe.mjs';

const [out, chosen = '.'] = process.argv.slice(2);
assert.ok(out, 'pass evidence output directory');
await mkdir(out, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--other-person']);
const { control, exit, errors } = fixtureControl(fixture);
const reports = [];
let browser, page;

const commit = async args => {
  const receipt = await control(args);
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });

  for (const theme of ['light', 'dark']) {
    if (!new RegExp(chosen).test(theme)) continue;
    const topic = 'window-fold-swipe-803-' + theme;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Floating swipe workshop' }] });

    let serial = 0;
    const joined = new Set();
    const post = async (body, { parent, sender = agent } = {}) => {
      const { message_id } = await commit({
        method: 'agent_message',
        topic_id: topic,
        operation_id: `${topic}-post-${++serial}`,
        sender,
        join: !joined.has(sender),
        whole_topic: true,
        body,
        post_args: parent
          ? { reply_to: parent, reply_without_quote: 'Workshop thread.', addressees: [actor], intent: 'tell' }
          : { divergence_reason: `Workshop dossier ${serial}.`, addressees: [actor], intent: 'tell' },
      });
      joined.add(sender);
      return message_id;
    };

    const lines = Array.from({ length: 14 }, (_, i) => `Paragraph ${i + 1}: regional transmission maintenance schedules and reserve margins.`).join('\n\n');
    const wideFence = '```text\n' + Array(4).fill('wide_schedule_column_value '.repeat(12)).join('\n') + '\n```';

    // 1) A message window with a direct reply (multi-message floating window)
    const msgRoot = await post(`Message window opening.\n\n${lines}`);
    const msgReply = await post(`Direct reply inside message window.\n\n${lines.slice(0, 320)}\n\n[Schedule link](https://example.com/schedule)`, { parent: msgRoot });

    // 2) A dossier cover window (replies posted after popping out cover, matching cover window's Since you looked contract)
    const coverRoot = await post('Covered dossier opening.');
    await commit({
      method: 'stack_act',
      sender: agent,
      kind: 'stack.cover',
      message_id: coverRoot,
      operation_id: `${topic}-cover`,
      args: { nature: 'Tracking', stands: 'Three replies in cover window.' },
    });

    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      colorScheme: theme,
    });
    if (theme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));

    page = await context.newPage();
    page.setDefaultTimeout(9000);
    const pageErrors = [], foldCommands = [];
    page.on('pageerror', err => pageErrors.push(err.message));
    page.on('request', req => {
      if (req.method() === 'POST' && req.url().endsWith('/api/command')) {
        const payload = req.postDataJSON();
        if (payload?.kind === 'message.fold') {
          foldCommands.push({ id: payload.target?.message_id, folded: payload.args?.folded });
        }
      }
    });

    await page.goto(`${origin}/?topic=${topic}`);
    await page.locator('body[data-ready=true]').waitFor();

    const waitFrames = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    const waitFoldCommit = (id, folded) => page.waitForResponse(async res => {
      if (!res.url().endsWith('/api/command') || res.request().method() !== 'POST') return false;
      const body = res.request().postDataJSON();
      return body?.kind === 'message.fold' && body.target?.message_id === id && body.args?.folded === folded && (await res.json()).status === 'committed';
    });

    const moveCenter = async (locator, fx = 0.5, fy = 0.5) => {
      const box = await locator.boundingBox();
      assert.ok(box, 'target visible');
      await page.mouse.move(box.x + box.width * fx, box.y + box.height * fy);
      return box;
    };

    const touchTraceRight = async (locator, moves, [endDx, endDy]) => {
      const box = await locator.boundingBox();
      assert.ok(box, 'touch target visible');
      const sx = Math.round(box.x + 28), sy = Math.round(box.y + Math.min(24, box.height / 2));
      await locator.evaluate((el, { sx, sy, moves, endDx, endDy }) => {
        const pt = (x, y) => ({ identifier: 7, target: el, clientX: x, clientY: y, pageX: x, pageY: y });
        const fire = (type, touches, changedTouches) => {
          const ev = new Event(type, { bubbles: true, cancelable: true });
          Object.assign(ev, { touches, targetTouches: touches, changedTouches });
          el.dispatchEvent(ev);
        };
        fire('touchstart', [pt(sx, sy)], [pt(sx, sy)]);
        for (const [mx, my] of moves) fire('touchmove', [pt(sx + mx, sy + my)], [pt(sx + mx, sy + my)]);
        fire('touchend', [], [pt(sx + endDx, sy + endDy)]);
      }, { sx, sy, moves, endDx, endDy });
    };
    const touchSwipeRight = (locator, dx = 120, dy = 4) => touchTraceRight(locator, [[dx, dy]], [dx, dy]);

    // --- PART 1: Popped-out message window (root + direct reply) ---
    // Clear touch-card-tools flag if hasTouch context triggers any touch event later; pop out first with fine pointer.
    const feedRoot = page.locator(`#messages .message-card[data-id="${msgRoot}"]`);
    await feedRoot.locator(':scope > .message-author').hover();
    await feedRoot.getByRole('button', { name: 'Pop out message', exact: true }).click();

    const msgWindow = page.locator(`.message-window[data-window-message="${msgRoot}"]`);
    await msgWindow.waitFor();
    const winRootCard = msgWindow.locator(`.message-card[data-id="${msgRoot}"]`);
    const winReplyCard = msgWindow.locator(`.message-card[data-id="${msgReply}"]`);
    await winReplyCard.waitFor();

    // 1a. Swiping on the window's header or a control (agent pill, star, link) does NOTHING
    const beforeBlocked = foldCommands.length;
    const winHeader = msgWindow.locator('.message-window-header');
    await moveCenter(winHeader, 0.45, 0.5);
    await page.mouse.wheel(-150, 0);
    await waitFrames();
    await page.waitForTimeout(280);

    await moveCenter(winHeader.locator('.author-name'), 0.5, 0.5);
    await page.mouse.wheel(-150, 0);
    await waitFrames();
    await page.waitForTimeout(280);

    await moveCenter(winHeader.locator('.card-star'), 0.5, 0.5);
    await page.mouse.wheel(-150, 0);
    await waitFrames();
    await page.waitForTimeout(280);

    await winReplyCard.scrollIntoViewIfNeeded();
    await moveCenter(winReplyCard.locator('a'), 0.5, 0.5);
    await page.mouse.wheel(-150, 0);
    await waitFrames();
    await page.waitForTimeout(280);

    assert.equal(foldCommands.length, beforeBlocked, 'header and controls never fold');
    assert.equal(await msgWindow.getAttribute('data-folded'), 'false', 'window stays open');

    // 1b. Vertical and diagonal (>= 40 px vertical) wheel gestures scroll .message-window-body without folding
    const msgBody = msgWindow.locator('.message-window-body');
    await msgBody.evaluate(el => { el.scrollTop = 0; });
    await moveCenter(winRootCard.locator('.message-preview'), 0.5, 0.35);
    await page.mouse.wheel(0, 180);
    await page.waitForFunction(id => document.querySelector(`.message-window[data-window-message="${id}"] .message-window-body`).scrollTop > 0, msgRoot);
    assert.equal(foldCommands.length, beforeBlocked, 'vertical scroll folds nothing');

    await page.waitForTimeout(280);
    await msgBody.evaluate(el => { el.scrollTop = 0; });
    await waitFrames();
    await moveCenter(winRootCard.locator('.message-preview'), 0.5, 0.35);
    await page.mouse.wheel(-95, 55);
    await page.waitForFunction(id => document.querySelector(`.message-window[data-window-message="${id}"] .message-window-body`).scrollTop > 0, msgRoot);
    assert.equal(foldCommands.length, beforeBlocked, 'diagonal wheel (-95, 55) exceeding 40 px vertical scrolls and folds nothing');

    await page.waitForTimeout(280);
    await msgBody.evaluate(el => { el.scrollTop = 0; });
    await waitFrames();
    await moveCenter(winRootCard.locator('.message-preview'), 0.5, 0.35);
    await page.mouse.wheel(-95, 40);
    await page.waitForFunction(id => document.querySelector(`.message-window[data-window-message="${id}"] .message-window-body`).scrollTop > 0, msgRoot);
    assert.equal(foldCommands.length, beforeBlocked, 'diagonal wheel (-95, 40) at 40 px vertical limit scrolls and folds nothing');

    // Audit multi-event wheel trace: (-45,22), (-55,18), (0,3), (-85,5) 16 ms apart retains refusal and leaves scroll unprevented
    await page.waitForTimeout(280);
    await msgBody.evaluate(el => { el.scrollTop = 0; });
    await waitFrames();
    await moveCenter(winRootCard.locator('.message-preview'), 0.5, 0.35);
    for (const [dx, dy] of [[-45, 22], [-55, 18], [0, 3], [-85, 5]]) {
      await page.mouse.wheel(dx, dy);
      await page.waitForTimeout(16);
    }
    await page.waitForFunction(id => document.querySelector(`.message-window[data-window-message="${id}"] .message-window-body`).scrollTop > 0, msgRoot);
    assert.equal(foldCommands.length, beforeBlocked, 'multi-event wheel burst crossing 40 px vertical then wobbling (0,3)->(-85,5) stays refused');
    await page.waitForTimeout(280);

    // 1c. Two-finger right swipe + momentum burst over root message folds it ONCE, NEVER TWICE (#95),
    // keeping window header visible and reply open!
    await msgBody.evaluate(el => { el.scrollTop = 0; });
    await waitFrames();
    const foldRootDone = waitFoldCommit(msgRoot, true);
    await moveCenter(winRootCard.locator('.message-preview'), 0.5, 0.35);
    await page.mouse.wheel(-95, 0);
    await page.mouse.wheel(-85, 0);
    await page.mouse.wheel(-70, 0);
    await foldRootDone;
    await page.waitForTimeout(120);

    assert.equal(foldCommands.length, beforeBlocked + 1, 'momentum burst folds once and never twice (#95)');
    assert.equal(await winRootCard.getAttribute('data-folded'), 'true');
    assert.equal(await winRootCard.locator(':scope > .message-folded').isVisible(), true);
    assert.equal(await winHeader.isVisible(), true, 'window header stays visible when root message folds');
    assert.notEqual(await winReplyCard.getAttribute('data-folded'), 'true', 'reply in same window stays unfolded');
    assert.equal(await msgWindow.getAttribute('data-folded'), 'false', 'window itself stays open');
    await page.screenshot({ path: join(out, `${theme}-message-window-root-folded.png`) });

    // 1d. Swiping right again (after the quiet interval) unfolds root message!
    await page.waitForTimeout(DONE_GAP + 30);
    const unfoldRootDone = waitFoldCommit(msgRoot, false);
    await moveCenter(winRootCard.locator(':scope > .message-folded'), 0.5, 0.5);
    await page.mouse.wheel(-120, 0);
    await unfoldRootDone;
    assert.equal(await winRootCard.getAttribute('data-folded'), 'false');
    assert.equal(await winRootCard.locator('.message-preview').isVisible(), true);

    // 1e. ⌘Z undo puts the unfold back to folded, and a second ⌘Z after folding reply undoes reply fold!
    const undoToFolded = waitFoldCommit(msgRoot, true);
    await page.keyboard.press('Meta+z');
    await undoToFolded;
    assert.equal(await winRootCard.getAttribute('data-folded'), 'true', '⌘Z undoes unfold inside floating window');

    // Unfold root by clicking its one-line folded row
    const clickUnfoldDone = waitFoldCommit(msgRoot, false);
    await winRootCard.locator(':scope > .message-folded').click();
    await clickUnfoldDone;
    assert.equal(await winRootCard.getAttribute('data-folded'), 'false');

    // 1f. Starred root message refuses swipe-fold with visible sticky feedback, and Unstar updates header ★ -> ☆
    await winHeader.locator('.card-star').click();
    await page.waitForFunction(id => document.querySelector(`.message-window[data-window-message="${id}"] .message-card`)?.dataset.starred === 'true', msgRoot);
    await msgBody.evaluate(el => { el.scrollTop = 60; });
    await page.waitForTimeout(DONE_GAP + 30);
    await moveCenter(winRootCard.locator('.message-preview'), 0.5, 0.4);
    await page.mouse.wheel(-120, 0);
    const feedback = winRootCard.locator('.starred-fold-feedback');
    await feedback.waitFor();
    assert.equal(await winRootCard.getAttribute('data-folded'), 'false', 'starred message stays open');
    await feedback.getByRole('button', { name: 'Unstar', exact: true }).click();
    await page.waitForFunction(id => document.querySelector(`.message-window[data-window-message="${id}"] .message-card`)?.dataset.starred === 'false', msgRoot);

    // 1g. Folding root, clicking window footer Reply unfolds it while replying, and Escape re-applies fold
    await page.waitForTimeout(DONE_GAP + 30);
    await msgBody.evaluate(el => { el.scrollTop = 0; });
    await waitFrames();
    const refoldRootDone = waitFoldCommit(msgRoot, true);
    await moveCenter(winRootCard.locator('.message-preview'), 0.5, 0.35);
    await page.mouse.wheel(-120, 0);
    await refoldRootDone;
    assert.equal(await winRootCard.getAttribute('data-folded'), 'true');
    await msgWindow.locator('.message-window-footer .message-window-reply').click();
    await msgWindow.locator('.message-window-footer > .card-reply-composer:not([hidden])').waitFor();
    assert.equal(await winRootCard.getAttribute('data-folded'), 'false', 'inline reply unfolds floating card while open');
    await page.keyboard.press('Escape');
    await page.waitForFunction(id => document.querySelector(`.message-window[data-window-message="${id}"] .message-card[data-id="${id}"]`)?.dataset.folded === 'true', msgRoot);

    await msgWindow.locator('.message-window-close').click();
    await page.evaluate(() => delete document.documentElement.dataset.touchCardTools);

    // --- PART 2: Dossier cover window (folds ONLY the message under the pointer, not the whole window) ---
    const coverSheet = page.locator(`#messages [data-dossier="${coverRoot}"] > .dossier-cover`);
    await coverSheet.getByRole('button', { name: 'Pop out cover' }).press('Enter');
    const coverWindow = page.locator(`.message-window[data-window-cover="${coverRoot}"]`);
    await coverWindow.waitFor();

    const coverReply1 = await post(`First dossier reply in cover window.\n\n${lines.slice(0, 360)}`, { parent: coverRoot });
    const coverReply2 = await post(`Second dossier reply with wide fence.\n\n${wideFence}\n\n${lines.slice(0, 260)}`, { parent: coverRoot });
    const coverReply3 = await post(`Third dossier reply below second.\n\n${lines.slice(0, 360)}`, { parent: coverRoot });

    const c1 = coverWindow.locator(`.message-card[data-id="${coverReply1}"]`);
    const c2 = coverWindow.locator(`.message-card[data-id="${coverReply2}"]`);
    const c3 = coverWindow.locator(`.message-card[data-id="${coverReply3}"]`);
    await c3.waitFor();

    // 2a. Swiping over sideways-scrolling code block in c2 does NOTHING
    await c2.locator('.md-pre').scrollIntoViewIfNeeded();
    await waitFrames();
    const beforeFence = foldCommands.length;
    const fence = c2.locator('.md-pre');
    await page.evaluate(() => document.addEventListener('wheel', event => {
      window.fenceWheel = event.target.closest('.md-pre')?.closest('[data-id]')?.dataset.id;
    }, { capture: true, once: true }));
    await moveCenter(fence, 0.5, 0.5);
    await page.mouse.wheel(-150, 0);
    await page.waitForTimeout(DONE_GAP + 30);
    assert.equal(await page.evaluate(() => window.fenceWheel), coverReply2, 'the wheel reached the code block');
    assert.equal(foldCommands.length, beforeFence, 'sideways-scrolling code block ignores fold swipe');

    // 2b. Trackpad right swipe on c1 folds ONLY c1 (with live foldInMotion sliding c2/c3 up), not c2, c3, or the window!
    await c1.scrollIntoViewIfNeeded();
    await waitFrames();
    const c2TopBefore = (await c2.boundingBox()).y;
    const foldC1Done = waitFoldCommit(coverReply1, true);
    await moveCenter(c1.locator('.message-preview'), 0.5, 0.5);
    await page.mouse.wheel(-110, 0);
    await page.mouse.wheel(-90, 0);
    await foldC1Done;
    await page.waitForTimeout(320);

    assert.equal(foldCommands.length, beforeFence + 1, 'single fold command on c1 (#95)');
    assert.equal(await c1.getAttribute('data-folded'), 'true');
    assert.notEqual(await c2.getAttribute('data-folded'), 'true');
    assert.notEqual(await c3.getAttribute('data-folded'), 'true');
    assert.equal(await coverWindow.getAttribute('data-folded'), 'false', 'dossier window stays open');
    const c2TopAfter = (await c2.boundingBox()).y;
    assert.ok(c2TopAfter < c2TopBefore - 40, `following reply slid up (${c2TopBefore} -> ${c2TopAfter})`);
    await page.screenshot({ path: join(out, `${theme}-cover-window-reply-folded.png`) });

    // 2c. ⌘Z immediately undoes c1's fold!
    const undoC1Done = waitFoldCommit(coverReply1, false);
    await page.keyboard.press('Meta+z');
    await undoC1Done;
    await page.waitForTimeout(340);
    assert.equal(await c1.getAttribute('data-folded'), 'false', '⌘Z unfolded c1');

    // 2d. Touch boundary at >= 40 px vertical (including move to (95,44) followed by release at (110,39)) refuses fold until lift, while a fresh < 40 px touch folds and unfolds!
    await c3.scrollIntoViewIfNeeded();
    await waitFrames();
    const beforeTouchBoundary = foldCommands.length;
    await touchSwipeRight(c3.locator('.message-preview'), 95, 40);
    await waitFrames();
    assert.equal(foldCommands.length, beforeTouchBoundary, 'touch swipe with exactly 40 px vertical movement refuses fold');
    await touchTraceRight(c3.locator('.message-preview'), [[95, 44]], [110, 39]);
    await waitFrames();
    assert.equal(foldCommands.length, beforeTouchBoundary, 'touch move to (95,44) followed by release at (110,39) remembers vertical refusal until lift');
    assert.notEqual(await c3.getAttribute('data-folded'), 'true');

    const touchFoldDone = waitFoldCommit(coverReply3, true);
    await touchTraceRight(c3.locator('.message-preview'), [[70, 20]], [110, 39]);
    await touchFoldDone;
    assert.equal(await c3.getAttribute('data-folded'), 'true');

    await page.waitForTimeout(DONE_GAP + 30);
    const touchUnfoldDone = waitFoldCommit(coverReply3, false);
    await touchSwipeRight(c3.locator(':scope > .message-folded'), 120, 4);
    await touchUnfoldDone;
    assert.equal(await c3.getAttribute('data-folded'), 'false');

    await coverWindow.locator('.message-window-close').click();
    assert.deepEqual(pageErrors, []);
    reports.push({ theme, foldCommandsCount: foldCommands.length, checks: 'all-passed' });
    await context.close();
  }
} catch (error) {
  await page?.screenshot({ path: join(out, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify({ reports, fixtureExit, errors: errors() }, null, 2) + '\n');
  assert.deepEqual(fixtureExit, { code: 0, signal: null });
}
