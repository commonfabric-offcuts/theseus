// Native browser checks for item 828 at 1280 (Chromium Compact & Roomy, Bookends & Paper, light & dark)
// and 390 (WebKit phone rail, light & dark).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out] = process.argv.slice(2);
assert.ok(out, 'Pass an output evidence directory');
await mkdir(out, { recursive: true });

const pw = await import(process.env.AIM_PLAYWRIGHT_CORE);

const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(child);
const report = { desktop: [], phone: [] };

const parseRgb = value => {
  const m = /rgba?\(([^)]+)\)/.exec(value ?? '');
  if (!m) return null;
  const parts = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
  return { r: parts[0], g: parts[1], b: parts[2], a: parts[3] ?? 1 };
};
const channel = c => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
const luminance = ({ r, g, b }) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
const contrastRatio = (fg, bg) => {
  const l1 = luminance(fg), l2 = luminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
};

async function measureButtonStyle(page, selector) {
  return page.evaluate(sel => {
    const el = document.querySelector(sel);
    const firstTopic = el?.parentElement?.querySelector('.ol-topic-list > a.nav-item:not([hidden])');
    const cs = getComputedStyle(el);
    const ts = firstTopic ? getComputedStyle(firstTopic) : null;
    const rect = el.getBoundingClientRect();
    let bg = null;
    for (let node = el; node; node = node.parentElement) {
      const c = getComputedStyle(node).backgroundColor;
      if (c && c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') { bg = c; break; }
    }
    const listCs = getComputedStyle(el.parentElement.querySelector('.ol-topic-list'));
    return {
      text: el.textContent,
      expanded: el.getAttribute('aria-expanded'),
      fontSize: cs.fontSize,
      borderTopWidth: cs.borderTopWidth,
      paddingLeft: parseFloat(cs.paddingLeft),
      topicPaddingLeft: ts ? parseFloat(ts.paddingLeft) + parseFloat(ts.borderLeftWidth) : null,
      height: rect.height,
      color: cs.color,
      background: bg,
      maskImage: listCs.maskImage,
      overflowX: document.documentElement.scrollWidth <= window.innerWidth,
      railOverflowX: (() => { const r = el.closest('.rail'); return !r || r.scrollWidth <= r.clientWidth + 1; })(),
    };
  }, selector);
}

try {
  const facts = await control({ method: 'ready' });
  const wMain = 'w828-main', wOther = 'w828-other', wShort = 'w828-short';
  await control({
    method: 'navigation_workspaces',
    workspaces: [
      { id: wMain, title: 'Editorial planning', purpose: '12 active topics + Done & Archived' },
      { id: wOther, title: 'Field operations', purpose: '10 active topics independent fold' },
      { id: wShort, title: 'Short outcome', purpose: '7 active topics shows no button' },
    ],
  });

  // Note: navigation_topics assigns newest list_position to the LAST topic in the array,
  // so create 14 topics in wMain where 2 become Done/Archived, leaving 12 active topics:
  // Active display order (top to bottom): main-12 (idx 0), main-11 (idx 1), ..., main-01 (idx 11).
  // Below the 7th (indices 7..11) are: main-05 (idx 7), main-04 (idx 8), main-03 (idx 9), main-02 (idx 10), main-01 (idx 11).
  const mainTopics = [
    { id: 'main-done', title: 'Completed spring issue', workspace_id: wMain },
    { id: 'main-arch', title: 'Archived winter notes', workspace_id: wMain },
    ...Array.from({ length: 12 }, (_, i) => ({
      id: `main-${String(i + 1).padStart(2, '0')}`,
      title: `Story desk ${String(i + 1).padStart(2, '0')}`,
      workspace_id: wMain,
    })),
  ];
  const otherTopics = Array.from({ length: 10 }, (_, i) => ({
    id: `other-${String(i + 1).padStart(2, '0')}`,
    title: `Depot route ${String(i + 1).padStart(2, '0')}`,
    workspace_id: wOther,
  }));
  // Note: each workspace also has a standing Conversation topic on page 1 if present,
  // so check actual Core active count for wShort and create topics so total active === 7.
  const shortSeed = Array.from({ length: 6 }, (_, i) => ({
    id: `short-${String(i + 1).padStart(2, '0')}`,
    title: `Briefing ${i + 1}`,
    workspace_id: wShort,
  }));
  await control({ method: 'navigation_topics', topics: [...mainTopics, ...otherTopics, ...shortSeed] });
  await control({ method: 'topic_state', operation_id: '828-done', topic_id: 'main-done', args: { state: 'done' } });
  await control({ method: 'topic_state', operation_id: '828-arch', topic_id: 'main-arch', args: { archived: true } });

  // Verify exact active list counts in Core (accounting for any standing Conversation topic).
  const checkCount = async wid => {
    const view = await control({ method: 'agent_view', actor: facts.actor, name: 'workspace_topics', args: { workspace_id: wid, build: false, limit: 50 } });
    const conv = (await control({ method: 'agent_view', actor: facts.actor, name: 'conversation', args: { workspace_id: wid } })).conversation;
    const ids = view.items.map(x => x.id);
    if (conv && !ids.includes(conv.topic_id)) ids.push(conv.topic_id);
    return ids;
  };
  let mainActive = await checkCount(wMain);
  // Ensure wMain has exactly 12 active topics and wShort has exactly 7 active topics.
  if (mainActive.length > 12) {
    // Move main-12 to done if Conversation added a 13th row.
    await control({ method: 'topic_state', operation_id: '828-trim-main', topic_id: 'main-12', args: { state: 'done' } });
    mainActive = await checkCount(wMain);
  }
  let shortActive = await checkCount(wShort);
  while (shortActive.length < 7) {
    const extraId = `short-extra-${shortActive.length + 1}`;
    await control({ method: 'navigation_topics', topics: [{ id: extraId, title: `Briefing ${shortActive.length + 1}`, workspace_id: wShort }] });
    shortActive = await checkCount(wShort);
  }
  assert.equal(mainActive.length, 12, `Expected 12 active topics in wMain, got ${mainActive.length}: ${mainActive}`);
  assert.equal(shortActive.length, 7, `Expected 7 active topics in wShort, got ${shortActive.length}: ${shortActive}`);

  // Three topics below the 7th in wMain needing the reader:
  // 1) main-04: waits on reader (yellow ? mark, read=true so 0 unread)
  // 2) main-02: unread message (count 1)
  // 3) main-01: open page (aria-current="page")
  const askRes = await control({
    method: 'agent_message', operation_id: '828-wait-ask', topic_id: 'main-04',
    sender: facts.agent, join: true, whole_topic: true, read: true,
    body: 'Can we lock the cover headline for Friday?',
    post_args: {
      addressees: [facts.actor], intent: 'ask', go_ahead: false, divergence_reason: 'Headline sign-off',
      ask_wait: {
        root_id: null, cover_revision: 0,
        questions: [{ actor_id: facts.actor, text: 'Lock Friday headline?', options: [], default: null, reason: 'Direct factual sign-off' }],
      },
    },
  });
  assert.equal(askRes.status, 'committed');

  const unreadRes = await control({
    method: 'agent_message', operation_id: '828-unread-msg', topic_id: 'main-02',
    sender: facts.agent, join: true, source: 'topic',
    body: 'Updated photo captions arrived from the desk.',
    divergence_reason: 'Caption batch update',
  });
  assert.equal(unreadRes.status, 'committed');

  // Starred dossier under main-05 (a quiet folded topic below the 7th!) and under main-10 (a top visible quiet topic).
  const starFoldedMsg = await control({
    method: 'agent_message', operation_id: '828-star-folded', topic_id: 'main-05',
    sender: facts.agent, join: true, whole_topic: true, read: true,
    body: 'Starred style guide in folded topic',
    post_args: { divergence_reason: 'Style guide dossier' },
  });
  const starVisibleMsg = await control({
    method: 'agent_message', operation_id: '828-star-visible', topic_id: 'main-10',
    sender: facts.agent, join: true, whole_topic: true, read: true,
    body: 'Starred style guide in visible topic',
    post_args: { divergence_reason: 'Visible style guide' },
  });
  await control({
    method: 'stack_act', kind: 'message.star', sender: facts.actor, topic_id: 'main-05',
    operation_id: '828-star-folded-cmd', message_id: starFoldedMsg.result.message_id, args: { starred: true },
  });
  await control({
    method: 'stack_act', kind: 'message.star', sender: facts.actor, topic_id: 'main-10',
    operation_id: '828-star-visible-cmd', message_id: starVisibleMsg.result.message_id, args: { starred: true },
  });

  // Seed a dossier on main-01 (open page) so main feed renders cleanly.
  await control({
    method: 'agent_message', operation_id: '828-open-topic-msg', topic_id: 'main-01',
    sender: facts.agent, join: true, whole_topic: true, read: true,
    body: 'Lead layout notes for Story desk 01.',
    post_args: { divergence_reason: 'Lead layout notes' },
  });

  // ---- 1. Desktop 1280 Chromium: Compact & Roomy × Bookends & Paper × Light & Dark ----
  const chrome = await pw.chromium.launch({ headless: true, executablePath: process.env.AIM_CHROME });
  try {
    for (const density of ['compact', 'roomy']) {
      for (const look of ['bookends', 'paper']) {
        for (const theme of ['light', 'dark']) {
          const key = `1280-${density}-${look}-${theme}`;
          const context = await chrome.newContext({ viewport: { width: 1280, height: 920 }, colorScheme: theme });
          const pageErrors = [];
          await context.addInitScript(({ look, roomy, instance, actor, wMain, wOther, wShort }) => {
            localStorage.setItem('theseus-look', look);
            localStorage.setItem('theseus-rail-roomy', roomy ? '1' : '0');
            sessionStorage.setItem(`aim-next.outline-open.${JSON.stringify([instance, actor])}`,
              JSON.stringify({ [wMain]: true, [wOther]: true, [wShort]: true }));
          }, { look, roomy: density === 'roomy', instance: facts.instance_id, actor: facts.actor, wMain, wOther, wShort });
          const page = await context.newPage();
          page.setDefaultTimeout(10000);
          page.on('pageerror', e => pageErrors.push(e.message));

          await page.goto(`${facts.origin}/?topic=main-01`);
          await page.locator('body[data-ready=true]').waitFor();

          const mainBtnSel = `.ol-outcome[data-workspace-id="${wMain}"] button.ol-topic-more`;
          const otherBtnSel = `.ol-outcome[data-workspace-id="${wOther}"] button.ol-topic-more`;
          const shortBtnSel = `.ol-outcome[data-workspace-id="${wShort}"] button.ol-topic-more`;
          await page.locator(mainBtnSel).waitFor({ state: 'visible' });
          await page.locator(otherBtnSel).waitFor({ state: 'visible' });
          // Wait for short outcome topics to finish loading.
          await page.waitForFunction(wid => {
            const o = document.querySelector(`.ol-outcome[data-workspace-id="${wid}"]`);
            return o?.querySelectorAll('.ol-topic-list > a[data-topic-id]').length === 7;
          }, wShort);

          // Check 1: Fold (12 topics, 3 below 7th needing reader -> 7 rows in list order + "＋ 5 more topics")
          const allOrder = await page.locator(`.ol-outcome[data-workspace-id="${wMain}"] .ol-topic-list > a[data-topic-id]`)
            .evaluateAll(nodes => nodes.map(n => n.dataset.topicId));
          const visibleOrder = await page.locator(`.ol-outcome[data-workspace-id="${wMain}"] .ol-topic-list > a[data-topic-id]:not([hidden])`)
            .evaluateAll(nodes => nodes.map(n => n.dataset.topicId));
          assert.equal(allOrder.length, 12);
          assert.equal(visibleOrder.length, 7);
          for (const id of ['main-04', 'main-02', 'main-01']) {
            assert.ok(allOrder.indexOf(id) >= 7, `${id} should sit below 7th in full order (${allOrder})`);
            assert.ok(visibleOrder.includes(id), `${id} needing reader must be visible`);
          }
          assert.deepEqual(visibleOrder, allOrder.filter(id => visibleOrder.includes(id)), 'visible rows keep list order');

          const style = await measureButtonStyle(page, mainBtnSel);
          const ratio = contrastRatio(parseRgb(style.color), parseRgb(style.background));
          assert.equal(style.text, '＋ 5 more topics');
          assert.equal(style.expanded, 'false');
          assert.equal(style.fontSize, '12.5px');
          assert.equal(style.borderTopWidth, '0px');
          assert.ok(Math.abs(style.height - 28) <= 1, `${key} height ${style.height} !== 28`);
          assert.ok(Math.abs(style.paddingLeft - style.topicPaddingLeft) <= 1.5,
            `${key} button paddingLeft ${style.paddingLeft} aligns with topic title ${style.topicPaddingLeft}`);
          assert.equal(style.maskImage, 'none');
          assert.equal(style.overflowX, true);
          assert.equal(style.railOverflowX, true);
          assert.ok(ratio >= 4.5, `${key} contrast ${ratio.toFixed(2)} < 4.5 (${style.color} on ${style.background})`);

          // Check 4: Short lists (7 topics -> all 7 visible, no button)
          assert.equal(await page.locator(shortBtnSel).isVisible(), false, '7-topic outcome shows no button');

          // Check 8: Starred dossier under visible topic shows; starred dossier under folded topic main-05 is hidden; Done & Archived foot unchanged.
          await page.waitForFunction(wid => {
            const o = document.querySelector(`.ol-outcome[data-workspace-id="${wid}"]`);
            const visStar = o?.querySelector('.ol-dossiers[data-parent-topic-id="main-10"] a');
            return Boolean(visStar && visStar.getClientRects().length > 0);
          }, wMain);
          const foldedStarVisible = await page.locator(`.ol-outcome[data-workspace-id="${wMain}"] .ol-dossiers[data-parent-topic-id="main-05"]`)
            .evaluateAll(nodes => nodes.some(n => !n.hidden && n.getClientRects().length > 0));
          assert.equal(foldedStarVisible, false, 'starred dossier under folded topic main-05 stays folded');
          const footWords = await page.locator(`.ol-outcome[data-workspace-id="${wMain}"] .ol-topic-foot summary:visible`)
            .evaluateAll(nodes => nodes.map(n => n.textContent));
          assert.ok(footWords.some(t => t.startsWith('Done (')), `Done foot visible: ${footWords}`);
          assert.ok(footWords.some(t => t.startsWith('Archived (')), `Archived foot visible: ${footWords}`);

          if (look === 'bookends' || (density === 'compact' && look === 'paper' && theme === 'light')) {
            await page.screenshot({ path: join(out, `${key}-folded.png`) });
          }

          // Check 2 & 5: Open, remember across reload without affecting wOther, keyboard reach & toggle, and do action twice in a row.
          if (look === 'bookends' && theme === 'light') {
            // Keyboard ArrowDown from main-01 (last visible row) reaches button without opening the fold.
            const lastVisible = page.locator(`.ol-outcome[data-workspace-id="${wMain}"] a[data-topic-id="main-01"]`);
            await lastVisible.focus();
            await page.keyboard.press('ArrowDown');
            assert.equal(await page.evaluate(sel => document.activeElement === document.querySelector(sel), mainBtnSel), true,
              'ArrowDown reaches the fold button');
            assert.equal(await page.locator(mainBtnSel).getAttribute('aria-expanded'), 'false',
              'focusing the button via keyboard does not auto-open the fold');

            // Tab out to next stop and Shift+Tab back reaches the button via KeyTree roving tabindex.
            await page.keyboard.press('Tab');
            assert.equal(await page.evaluate(sel => document.activeElement !== document.querySelector(sel), mainBtnSel), true);
            await page.keyboard.press('Shift+Tab');
            assert.equal(await page.evaluate(sel => document.activeElement === document.querySelector(sel), mainBtnSel), true,
              'Shift+Tab returns directly to the fold button in KeyTree');

            // Enter opens all 12 in order, changes button to "− Show fewer", keeps focus on button.
            await page.keyboard.press('Enter');
            assert.equal(await page.locator(mainBtnSel).textContent(), '− Show fewer');
            assert.equal(await page.locator(mainBtnSel).getAttribute('aria-expanded'), 'true');
            assert.equal(await page.evaluate(sel => document.activeElement === document.querySelector(sel), mainBtnSel), true,
              'focus stays on button after opening');
            const openIds = await page.locator(`.ol-outcome[data-workspace-id="${wMain}"] .ol-topic-list > a[data-topic-id]:not([hidden])`)
              .evaluateAll(nodes => nodes.map(n => n.dataset.topicId));
            assert.deepEqual(openIds, allOrder, 'all 12 topics visible in list order');

            // Starred dossier under main-05 unfolds with its parent topic!
            await page.waitForFunction(wid => {
              const star = document.querySelector(`.ol-outcome[data-workspace-id="${wid}"] .ol-dossiers[data-parent-topic-id="main-05"] a`);
              return Boolean(star && !star.closest('[hidden]') && star.getClientRects().length > 0);
            }, wMain);

            await page.screenshot({ path: join(out, `${key}-open.png`) });

            // Reload: wMain is still open ("− Show fewer", 12 rows), while wOther is still folded (7 rows).
            await page.reload();
            await page.locator('body[data-ready=true]').waitFor();
            await page.locator(mainBtnSel).waitFor({ state: 'visible' });
            await page.locator(otherBtnSel).waitFor({ state: 'visible' });
            assert.equal(await page.locator(mainBtnSel).textContent(), '− Show fewer');
            assert.equal(await page.locator(mainBtnSel).getAttribute('aria-expanded'), 'true');
            assert.equal(await page.locator(`.ol-outcome[data-workspace-id="${wMain}"] .ol-topic-list > a[data-topic-id]:not([hidden])`).count(), 12);
            assert.equal(await page.locator(otherBtnSel).getAttribute('aria-expanded'), 'false');
            assert.equal(await page.locator(`.ol-outcome[data-workspace-id="${wOther}"] .ol-topic-list > a[data-topic-id]:not([hidden])`).count(), 7);

            // Space toggles "− Show fewer" back to folded ("＋ 5 more topics") and keeps focus on button; do toggle twice!
            await page.locator(mainBtnSel).focus();
            await page.keyboard.press(' ');
            assert.equal(await page.locator(mainBtnSel).textContent(), '＋ 5 more topics');
            assert.equal(await page.locator(mainBtnSel).getAttribute('aria-expanded'), 'false');
            assert.equal(await page.evaluate(sel => document.activeElement === document.querySelector(sel), mainBtnSel), true);
            // Click -> Enter round-trip (verifies returnIntent leaves Enter to button even after mouse click!).
            await page.locator(mainBtnSel).click();
            assert.equal(await page.locator(mainBtnSel).getAttribute('aria-expanded'), 'true');
            await page.keyboard.press('Enter');
            assert.equal(await page.locator(mainBtnSel).getAttribute('aria-expanded'), 'false');
            assert.equal(await page.locator('#new-message-sheet[open]').count(), 0, 'Enter on button never opens composer');
          }

          report.desktop.push({ key, contrast: Number(ratio.toFixed(2)), style, visibleOrder });
          assert.deepEqual(pageErrors, []);
          await context.close();
        }
      }
    }

    // Check 3: Live SSE "Rows stay put" check on wOther (10 quiet topics initially -> 7 visible + "＋ 3 more topics")
    {
      const context = await chrome.newContext({ viewport: { width: 1280, height: 920 }, colorScheme: 'light' });
      await context.addInitScript(({ instance, actor, wMain, wOther }) => {
        sessionStorage.setItem(`aim-next.outline-open.${JSON.stringify([instance, actor])}`,
          JSON.stringify({ [wMain]: true, [wOther]: true }));
      }, { instance: facts.instance_id, actor: facts.actor, wMain, wOther });
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      await page.goto(`${facts.origin}/?topic=main-01`);
      await page.locator('body[data-ready=true]').waitFor();
      const otherList = page.locator(`.ol-outcome[data-workspace-id="${wOther}"] .ol-topic-list`);
      const otherBtn = page.locator(`.ol-outcome[data-workspace-id="${wOther}"] button.ol-topic-more`);
      await otherBtn.waitFor({ state: 'visible' });
      // Focus and pointer away from wOther
      await page.locator('#main').click({ position: { x: 600, y: 200 } });
      await page.mouse.move(900, 500);

      const initialOther = await otherList.locator(':scope > a[data-topic-id]:not([hidden])')
        .evaluateAll(nodes => nodes.map(n => n.dataset.topicId));
      assert.equal(initialOther.length, 7);
      assert.equal(initialOther.includes('other-02'), false);
      assert.equal(initialOther.includes('other-01'), false);

      // Pointer away: quiet folded topic other-02 gets a new message -> joins visible rows in order, last quiet row folds.
      await control({
        method: 'agent_message', operation_id: '828-live-away', topic_id: 'other-02',
        sender: facts.agent, join: true, source: 'topic', body: 'Dispatch update while pointer away',
        divergence_reason: 'Dispatch away',
      });
      await page.waitForFunction(wid => {
        const ids = [...document.querySelectorAll(`.ol-outcome[data-workspace-id="${wid}"] .ol-topic-list > a[data-topic-id]:not([hidden])`)]
          .map(n => n.dataset.topicId);
        return ids.includes('other-02') && ids.length === 7;
      }, wOther);
      const afterAway = await otherList.locator(':scope > a[data-topic-id]:not([hidden])')
        .evaluateAll(nodes => nodes.map(n => n.dataset.topicId));
      assert.equal(afterAway.length, 7);
      assert.equal(afterAway.at(-1), 'other-02');
      assert.equal(afterAway.includes(initialOther.at(-1)), false, 'last quiet row folded');

      // Pointer over wOther's list: quiet folded topic other-01 gets a new message -> nothing moves until pointer leaves!
      const box = await otherList.boundingBox();
      await page.mouse.move(box.x + 40, box.y + 15);
      await control({
        method: 'agent_message', operation_id: '828-live-held', topic_id: 'other-01',
        sender: facts.agent, join: true, source: 'topic', body: 'Dispatch update while pointer over list',
        divergence_reason: 'Dispatch held',
      });
      // Wait until Core/SSE delivers the unread count onto the hidden DOM link other-01 while confirming visible rows stay put!
      await page.waitForFunction(wid => {
        const link = document.querySelector(`.ol-outcome[data-workspace-id="${wid}"] a[data-topic-id="other-01"]`);
        return Boolean(link?.querySelector('.unread-count'));
      }, wOther);
      await page.waitForTimeout(120);
      const whileHovered = await otherList.locator(':scope > a[data-topic-id]:not([hidden])')
        .evaluateAll(nodes => nodes.map(n => n.dataset.topicId));
      assert.deepEqual(whileHovered, afterAway, 'nothing moves while pointer is over the list');

      // Move pointer away -> other-01 immediately joins visible rows!
      await page.mouse.move(900, 500);
      await page.waitForFunction(wid => {
        const ids = [...document.querySelectorAll(`.ol-outcome[data-workspace-id="${wid}"] .ol-topic-list > a[data-topic-id]:not([hidden])`)]
          .map(n => n.dataset.topicId);
        return ids.includes('other-01') && ids.length === 7;
      }, wOther);
      await context.close();
    }

    // Check 9: Live transition of a folded quiet row + its starred dossier child into open Done and open Archived (and back).
    {
      const context = await chrome.newContext({ viewport: { width: 1280, height: 920 }, colorScheme: 'light' });
      const pageErrors = [];
      await context.addInitScript(({ instance, actor, wMain }) => {
        sessionStorage.setItem(`aim-next.outline-open.${JSON.stringify([instance, actor])}`,
          JSON.stringify({ [wMain]: true }));
      }, { instance: facts.instance_id, actor: facts.actor, wMain });
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      page.on('pageerror', e => pageErrors.push(e.message));
      await page.goto(`${facts.origin}/?topic=main-01`);
      await page.locator('body[data-ready=true]').waitFor();

      const mainBtnSel = `.ol-outcome[data-workspace-id="${wMain}"] button.ol-topic-more`;
      await page.locator(mainBtnSel).waitFor({ state: 'visible' });

      // Expand once so OutlineDossiers mounts and caches .ol-dossiers for main-05, then fold again so both carry fold state.
      await page.locator(mainBtnSel).click();
      await page.waitForFunction(wid => {
        const star = document.querySelector(`.ol-outcome[data-workspace-id="${wid}"] .ol-dossiers[data-parent-topic-id="main-05"] a`);
        return Boolean(star && star.getClientRects().length > 0);
      }, wMain);
      await page.locator(mainBtnSel).click();
      await page.waitForFunction(wid => {
        const row = document.querySelector(`.ol-outcome[data-workspace-id="${wid}"] .ol-topic-list > a[data-topic-id="main-05"]`);
        return Boolean(row && row.hidden && row.dataset.railFold === 'folded');
      }, wMain);

      // Open Done and Archived disclosures in wMain's footer, then move focus and pointer out of the rail.
      const summaries = page.locator(`.ol-outcome[data-workspace-id="${wMain}"] .ol-topic-foot details.topic-group > summary`);
      const sumCount = await summaries.count();
      for (let idx = 0; idx < sumCount; idx++) await summaries.nth(idx).click();
      await page.locator('#main').click({ position: { x: 600, y: 200 } });
      await page.mouse.move(900, 500);

      // 1) Another tab marks folded main-05 Done -> reused row and its starred dossier child must appear visible in open Done!
      await control({ method: 'topic_state', operation_id: '828-live-footer-done', topic_id: 'main-05', args: { state: 'done' } });
      await page.waitForFunction(wid => {
        const foot = document.querySelector(`.ol-outcome[data-workspace-id="${wid}"] .ol-topic-foot`);
        const row = foot?.querySelector('details.topic-group[open] a[data-topic-id="main-05"]');
        const star = foot?.querySelector('details.topic-group[open] .ol-dossiers[data-parent-topic-id="main-05"]');
        const starLink = star?.querySelector('a');
        return Boolean(
          row && !row.hidden && !row.hasAttribute('data-rail-fold') &&
          getComputedStyle(row).display !== 'none' && row.getBoundingClientRect().height >= 24 &&
          star && !star.hidden && !star.hasAttribute('data-rail-fold') &&
          getComputedStyle(star).display !== 'none' && starLink && starLink.getClientRects().length > 0
        );
      }, wMain);
      assert.equal(await page.locator(mainBtnSel).textContent(), '＋ 4 more topics');

      // 2) Reopen main-05 back to active (folds again in active list), then archive into open Archived!
      await control({ method: 'topic_state', operation_id: '828-live-footer-reopen', topic_id: 'main-05', args: { state: 'active' } });
      await page.waitForFunction(wid => {
        const row = document.querySelector(`.ol-outcome[data-workspace-id="${wid}"] .ol-topic-list > a[data-topic-id="main-05"]`);
        return Boolean(row && row.hidden && row.dataset.railFold === 'folded');
      }, wMain);
      assert.equal(await page.locator(mainBtnSel).textContent(), '＋ 5 more topics');

      await control({ method: 'topic_state', operation_id: '828-live-footer-archive', topic_id: 'main-05', args: { archived: true } });
      await page.waitForFunction(wid => {
        const foot = document.querySelector(`.ol-outcome[data-workspace-id="${wid}"] .ol-topic-foot`);
        const row = foot?.querySelector('details.topic-group[open] a[data-topic-id="main-05"]');
        const star = foot?.querySelector('details.topic-group[open] .ol-dossiers[data-parent-topic-id="main-05"]');
        const starLink = star?.querySelector('a');
        return Boolean(
          row && !row.hidden && !row.hasAttribute('data-rail-fold') &&
          getComputedStyle(row).display !== 'none' && row.getBoundingClientRect().height >= 24 &&
          star && !star.hidden && !star.hasAttribute('data-rail-fold') &&
          getComputedStyle(star).display !== 'none' && starLink && starLink.getClientRects().length > 0
        );
      }, wMain);
      assert.equal(await page.locator(mainBtnSel).textContent(), '＋ 4 more topics');

      // Restore main-05 back to active before 390 WebKit checks run.
      await control({ method: 'topic_state', operation_id: '828-live-footer-unarchive', topic_id: 'main-05', args: { archived: false } });
      await page.waitForFunction(wid => {
        const row = document.querySelector(`.ol-outcome[data-workspace-id="${wid}"] .ol-topic-list > a[data-topic-id="main-05"]`);
        return Boolean(row && row.hidden && row.dataset.railFold === 'folded');
      }, wMain);
      assert.equal(await page.locator(mainBtnSel).textContent(), '＋ 5 more topics');
      assert.deepEqual(pageErrors, []);
      report.footerTransition = { done: true, archived: true, restored: true };
      await context.close();
    }
  } finally {
    await chrome.close();
  }

  // ---- 2. Phone 390 WebKit rail: Light & Dark ----
  const webkit = await pw.webkit.launch();
  try {
    for (const theme of ['light', 'dark']) {
      const key = `390-webkit-${theme}`;
      const context = await webkit.newContext({
        viewport: { width: 390, height: 844 },
        colorScheme: theme,
        hasTouch: true,
      });
      const pageErrors = [];
      await context.addInitScript(({ instance, actor, wMain, wShort }) => {
        localStorage.setItem('theseus-look', 'bookends');
        sessionStorage.setItem(`aim-next.outline-open.${JSON.stringify([instance, actor])}`,
          JSON.stringify({ [wMain]: true, [wShort]: true }));
      }, { instance: facts.instance_id, actor: facts.actor, wMain, wShort });
      const page = await context.newPage();
      let leaving = false;
      page.setDefaultTimeout(12000);
      page.on('pageerror', e => {
        if (leaving && /\/api\/view due to access control checks\.$/.test(e.message)) return;
        pageErrors.push(e.message);
      });

      await page.goto(`${facts.origin}/?topic=main-01`);
      await page.locator('body[data-ready=true]').waitFor();
      await page.locator('#rail-open').tap();
      await page.locator('#rail.open').waitFor();

      const mainBtnSel = `.ol-outcome[data-workspace-id="${wMain}"] button.ol-topic-more`;
      const shortBtnSel = `.ol-outcome[data-workspace-id="${wShort}"] button.ol-topic-more`;
      await page.locator(mainBtnSel).waitFor({ state: 'visible' });

      const visibleOrder = await page.locator(`.ol-outcome[data-workspace-id="${wMain}"] .ol-topic-list > a[data-topic-id]:not([hidden])`)
        .evaluateAll(nodes => nodes.map(n => n.dataset.topicId));
      assert.equal(visibleOrder.length, 7);
      for (const id of ['main-04', 'main-02', 'main-01']) assert.ok(visibleOrder.includes(id));

      const style = await measureButtonStyle(page, mainBtnSel);
      const ratio = contrastRatio(parseRgb(style.color), parseRgb(style.background));
      assert.equal(style.text, '＋ 5 more topics');
      assert.equal(style.expanded, 'false');
      assert.equal(style.fontSize, '12.5px');
      assert.equal(style.borderTopWidth, '0px');
      assert.ok(Math.abs(style.height - 44) <= 1, `${key} phone height ${style.height} !== 44`);
      assert.equal(style.maskImage, 'none');
      assert.equal(style.railOverflowX, true);
      assert.ok(ratio >= 4.5, `${key} contrast ${ratio.toFixed(2)} < 4.5`);
      assert.equal(await page.locator(shortBtnSel).isVisible(), false);

      await page.screenshot({ path: join(out, `${key}-folded.png`) });

      await page.locator(mainBtnSel).tap();
      assert.equal(await page.locator(mainBtnSel).textContent(), '− Show fewer');
      assert.equal(await page.locator(mainBtnSel).getAttribute('aria-expanded'), 'true');
      assert.equal(await page.locator(`.ol-outcome[data-workspace-id="${wMain}"] .ol-topic-list > a[data-topic-id]:not([hidden])`).count(), 12);
      assert.equal(await page.locator('#rail.open').count(), 1, 'tapping fold button keeps phone drawer open');

      if (theme === 'light') await page.screenshot({ path: join(out, `${key}-open.png`) });

      // Reload and re-open phone drawer: open choice persisted on WebKit too!
      leaving = true;
      await page.reload();
      await page.locator('body[data-ready=true]').waitFor();
      leaving = false;
      await page.locator('#rail-open').tap();
      await page.locator(mainBtnSel).waitFor({ state: 'visible' });
      assert.equal(await page.locator(mainBtnSel).textContent(), '− Show fewer');
      assert.equal(await page.locator(mainBtnSel).getAttribute('aria-expanded'), 'true');

      // Tap "− Show fewer" folds back to 7 rows.
      await page.locator(mainBtnSel).tap();
      assert.equal(await page.locator(mainBtnSel).textContent(), '＋ 5 more topics');
      assert.equal(await page.locator(`.ol-outcome[data-workspace-id="${wMain}"] .ol-topic-list > a[data-topic-id]:not([hidden])`).count(), 7);

      report.phone.push({ key, webkitVersion: webkit.version(), contrast: Number(ratio.toFixed(2)), style });
      assert.deepEqual(pageErrors, []);
      await context.close();
    }
  } finally {
    await webkit.close();
  }
} finally {
  child.stdin.end();
  report.cleanup = { fixture: await exit, errors: errors() };
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  assert.deepEqual(report.cleanup.fixture, { code: 0, signal: null });
}
console.log(JSON.stringify({ desktop: report.desktop.length, phone: report.phone.length, pass: true }));
