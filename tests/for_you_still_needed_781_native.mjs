import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const hasWebkit = (() => { try { return existsSync(webkit.executablePath()); } catch { return false; } })();
const [output, filter = ''] = process.argv.slice(2);
assert.ok(output && process.env.AIM_CHROME);
await mkdir(output, { recursive: true });

const separated = (a, b) =>
  a.x + a.width <= b.x + 1 || b.x + b.width <= a.x + 1 ||
  a.y + a.height <= b.y + 1 || b.y + b.height <= a.y + 1;

const cases = [
  { label: 'desktop-1280-light', launcher: chromium, width: 1280, scheme: 'light', look: 'paper' },
  { label: 'desktop-1280-dark', launcher: chromium, width: 1280, scheme: 'dark', look: 'bookends' },
  { label: 'phone-390-light', launcher: webkit, width: 390, scheme: 'light', look: 'paper' },
  { label: 'phone-390-dark', launcher: webkit, width: 390, scheme: 'dark', look: 'bookends' },
];

const reports = [];

for (const { label, launcher, width, scheme, look } of cases.filter(c => c.label.includes(filter))) {
  const phone = width === 390;
  const engine = phone && hasWebkit ? launcher : chromium;
  const browser = await engine.launch(engine === webkit ? {} : { executablePath: process.env.AIM_CHROME });
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
  const { control, exit, errors } = fixtureControl(child);
  try {
    const { origin } = await control({ method: 'ready' });
    const ids = await control({ method: 'for-you-still-needed-781' });

    const context = await browser.newContext({
      viewport: { width, height: 880 },
      colorScheme: scheme,
      hasTouch: phone,
      reducedMotion: 'reduce',
    });
    if (look === 'paper') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const pageErrors = [], checkCommands = [];
    page.on('pageerror', err => pageErrors.push(err.message));
    page.on('request', req => {
      if (req.method() === 'POST' && req.url().endsWith('/api/command')) {
        const body = req.postDataJSON();
        if (body?.kind === 'for_you.check') checkCommands.push(body.target?.ask_id);
      }
    });

    await page.goto(`${origin}/?topic=t1`);
    await page.locator('body[data-ready=true]').waitFor();

    const press = locator => phone ? locator.tap() : locator.click();
    const surface = page.locator(phone ? '#for-you-sheet' : '.for-you-window');
    const opener = phone ? page.locator('#phone-for-you[aria-haspopup=dialog]') : surface.locator('.floating-window-title');
    const heading = phone ? surface.locator('#for-you-sheet-title') : surface.locator('.floating-window-name');
    const row = root => surface.locator(`.for-you-list-row[data-dossier="${root}"]`);

    await press(opener);
    if (!phone) {
      const dragToY = async (locator, targetY) => {
        const box = await locator.boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width / 2, targetY, { steps: 8 });
        await page.mouse.up();
      };
      await dragToY(opener, 180);
      await dragToY(surface.locator('.floating-window-grip'), 780);
    }
    for (const root of [ids.fresh, ids.six_hour, ids.two_day, ids.preview]) {
      await row(root).waitFor({ state: 'visible' });
    }
    assert.equal(await heading.textContent(), 'For you · 4');

    // 1. Fresh (< 4h) Ask: circled question mark in the top-right corner, no pill or footer dismiss.
    const freshRow = row(ids.fresh);
    await freshRow.scrollIntoViewIfNeeded();
    const freshGeom = await freshRow.evaluate(el => {
      const card = el.querySelector('.agent-card-wait-row').getBoundingClientRect();
      const meta = el.querySelector('.agent-card-wait-meta').getBoundingClientRect();
      const time = el.querySelector('.agent-card-wait-meta time').getBoundingClientRect();
      const source = el.querySelector('.agent-card-wait-source').getBoundingClientRect();
      const corner = el.querySelector('.for-you-check-corner');
      const box = corner?.getBoundingClientRect();
      const icon = corner?.querySelector('svg[data-glyph=still-needed]');
      const iconBox = icon?.getBoundingClientRect();
      return {
        hasCorner: Boolean(corner),
        icon: iconBox && { width: iconBox.width, height: iconBox.height, hidden: icon.getAttribute('aria-hidden') },
        title: corner?.getAttribute('title'),
        aria: corner?.getAttribute('aria-label'),
        hasPill: Boolean(el.querySelector('.for-you-still-needed')),
        hasDismiss: Boolean(el.querySelector('.for-you-dismiss')),
        box: box ? { x: box.x, y: box.y, width: box.width, height: box.height } : null,
        topRight: Boolean(box && box.x >= time.right - 2 && box.x + box.width <= card.right + 2 && box.y <= meta.bottom),
        noOverlapTime: Boolean(box && (box.x >= time.right - 1)),
        noOverlapWords: Boolean(box && (box.y + box.height <= source.top + 3)),
      };
    });
    assert.equal(freshGeom.hasCorner, true, `${label}: fresh Ask has the Still needed? corner`);
    assert.deepEqual(freshGeom.icon, { width: 14, height: 14, hidden: 'true' });
    assert.equal(freshGeom.title, null);
    assert.equal(freshGeom.aria, 'Ask if still needed');
    assert.equal(freshGeom.hasPill, false);
    assert.equal(freshGeom.hasDismiss, false);
    assert.equal(freshGeom.topRight, true, JSON.stringify(freshGeom));
    assert.equal(freshGeom.noOverlapTime, true, JSON.stringify(freshGeom));
    assert.equal(freshGeom.noOverlapWords, true, JSON.stringify(freshGeom));
    if (phone) assert.ok(freshGeom.box.width >= 44 && freshGeom.box.height >= 44, JSON.stringify(freshGeom.box));

    // 2. 6-hour (4–24h) Ask: outlined "Still needed?" pill after Reply…, same size as option pills
    const sixRow = row(ids.six_hour);
    await sixRow.scrollIntoViewIfNeeded();
    const sixGeom = await sixRow.evaluate(el => {
      const opt = el.querySelector('.ask-choice-chip:not(.ask-choice-other):not(.for-you-still-needed)');
      const rep = el.querySelector('.ask-choice-other');
      const pill = el.querySelector('button.ask-choice-chip.for-you-still-needed');
      const optBox = opt.getBoundingClientRect();
      const pillBox = pill.getBoundingClientRect();
      const cs = getComputedStyle(pill);
      const optCs = getComputedStyle(opt);
      return {
        text: pill.textContent,
        aged: pill.classList.contains('for-you-still-needed-aged'),
        afterReply: rep.nextElementSibling === pill,
        sameHeight: Math.abs(pillBox.height - optBox.height) <= 1,
        sameFontSize: cs.fontSize === optCs.fontSize,
        sameRadius: cs.borderRadius === optCs.borderRadius,
        hasBorder: parseFloat(cs.borderTopWidth) >= 1 && cs.borderTopColor !== 'rgba(0, 0, 0, 0)',
        transparentBg: cs.backgroundColor === 'rgba(0, 0, 0, 0)' || cs.backgroundColor === 'transparent',
        hasCorner: Boolean(el.querySelector('.for-you-check-corner')),
        hasDismiss: Boolean(el.querySelector('.for-you-dismiss')),
      };
    });
    assert.deepEqual(sixGeom, {
      text: 'Still needed?',
      aged: false,
      afterReply: true,
      sameHeight: true,
      sameFontSize: true,
      sameRadius: true,
      hasBorder: true,
      transparentBg: true,
      hasCorner: false,
      hasDismiss: false,
    }, `${label}: 6-hour Ask outlined pill`);

    // 3. 2-day (>= 24h) Ask: yellow "Still needed?" pill (#e2b45f bg, #1b1404 ink) after Reply…, no Stale? tag
    const twoDayRow = row(ids.two_day);
    await twoDayRow.scrollIntoViewIfNeeded();
    const twoDayGeom = await twoDayRow.evaluate(el => {
      const opt = el.querySelector('.ask-choice-chip:not(.ask-choice-other):not(.for-you-still-needed)');
      const rep = el.querySelector('.ask-choice-other');
      const pill = el.querySelector('button.ask-choice-chip.for-you-still-needed.for-you-still-needed-aged');
      const optBox = opt.getBoundingClientRect();
      const pillBox = pill.getBoundingClientRect();
      const cs = getComputedStyle(pill);
      return {
        text: pill.textContent,
        afterReply: rep.nextElementSibling === pill,
        sameHeight: Math.abs(pillBox.height - optBox.height) <= 1,
        bg: cs.backgroundColor,
        ink: cs.color,
        hasStaleTag: el.textContent.includes('Stale?'),
        hasCorner: Boolean(el.querySelector('.for-you-check-corner')),
        hasDismiss: Boolean(el.querySelector('.for-you-dismiss')),
      };
    });
    assert.deepEqual(twoDayGeom, {
      text: 'Still needed?',
      afterReply: true,
      sameHeight: true,
      bg: 'rgb(226, 180, 95)',
      ink: 'rgb(27, 20, 4)',
      hasStaleTag: false,
      hasCorner: false,
      hasDismiss: false,
    }, `${label}: 2-day Ask yellow pill`);

    // 4. Day-old "To accept" preview: plain ✕ in the footer, without an Ask check control.
    const prevRow = row(ids.preview);
    await prevRow.scrollIntoViewIfNeeded();
    const prevGeom = await prevRow.evaluate(el => ({
      hasCorner: Boolean(el.querySelector('.for-you-check-corner')),
      hasPill: Boolean(el.querySelector('.for-you-still-needed')),
      hasFooterDismiss: Boolean(el.querySelector('.for-you-footer > .for-you-dismiss')),
      dismissAria: el.querySelector('.for-you-dismiss')?.getAttribute('aria-label'),
    }));
    assert.deepEqual(prevGeom, {
      hasCorner: false,
      hasPill: false,
      hasFooterDismiss: true,
      dismissAria: 'Hide this dossier until its cover changes',
    }, `${label}: day-old preview plain ✕`);

    await surface.evaluate(el => {
      const scroller = el.querySelector('.floating-window-body, .for-you-sheet-body');
      if (scroller) scroller.scrollTop = 0;
    });
    await page.screenshot({ path: join(output, `${label}-four-states.png`) });
    await twoDayRow.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(output, `${label}-two-day-yellow.png`) });

    // 5. Press all three Ask controls -> each calls for_you.check, shows "✓ Asked <agent> if it's still needed", collapses, and drops count!
    const pressCheck = async (rootId, buttonLocator, agentName, expectedCountText) => {
      const r = row(rootId);
      await r.scrollIntoViewIfNeeded();
      await press(buttonLocator);
      await r.locator('.for-you-result').filter({ hasText: `✓ Asked ${agentName} if it's still needed` }).waitFor();
      assert.equal(await heading.textContent(), expectedCountText);
      await r.waitFor({ state: 'detached' });
    };

    await pressCheck(ids.fresh, freshRow.locator('.for-you-check-corner'), 'Builder', 'For you · 3');
    await pressCheck(ids.six_hour, sixRow.locator('.for-you-still-needed'), 'Reviewer', 'For you · 2');
    await pressCheck(ids.two_day, twoDayRow.locator('.for-you-still-needed-aged'), 'Builder', 'For you · 1');

    assert.deepEqual(checkCommands, [ids.fresh, ids.six_hour, ids.two_day]);
    const coreState = await control({ method: 'for-you-checking-781' });
    assert.equal(coreState.checking_count, 3);

    // 6. Press plain ✕ on day-old preview -> hides locally without calling for_you.check!
    await prevRow.scrollIntoViewIfNeeded();
    await press(prevRow.locator('.for-you-dismiss'));
    await prevRow.waitFor({ state: 'detached' });
    assert.equal(checkCommands.length, 3, 'preview ✕ never calls for_you.check');
    await surface.getByText('Nothing here needs you', { exact: true }).waitFor();

    // 7. Age-boundary focus preservation (4h and 24h) + retry operation_id preservation across age redraw!
    // 7a. Focus Reply… across 4h and 24h boundaries -> stays on Reply…
    for (const [edge, pillSelector] of [['4h', '.for-you-still-needed'], ['24h', '.for-you-still-needed-aged']]) {
      const { root } = await control({
        method: 'for-you-still-needed-781-boundary',
        edge,
        lead_ms: 850,
        text: `Reply focus across ${edge} (${label})?`,
      });
      const r = row(root);
      await r.waitFor({ state: 'visible' });
      await r.locator('.ask-choice-other').focus();
      assert.equal(await r.locator('.ask-choice-other').evaluate(el => document.activeElement === el), true);
      await r.locator(pillSelector).waitFor({ state: 'visible' });
      assert.equal(
        await r.locator('.ask-choice-other').evaluate(el => document.activeElement === el),
        true,
        `${label}: Reply… preserved focus across ${edge} boundary`
      );
      await press(r.getByRole('button', { name: /Approve/ }));
      await r.waitFor({ state: 'detached' });
    }

    // 7b. Focus an answer choice ('Hold') across 4h and 24h boundaries -> stays on 'Hold'
    for (const [edge, pillSelector] of [['4h', '.for-you-still-needed'], ['24h', '.for-you-still-needed-aged']]) {
      const { root } = await control({
        method: 'for-you-still-needed-781-boundary',
        edge,
        lead_ms: 850,
        text: `Choice focus across ${edge} (${label})?`,
      });
      const r = row(root);
      await r.waitFor({ state: 'visible' });
      const holdBtn = r.getByRole('button', { name: 'Hold', exact: true });
      await holdBtn.focus();
      assert.equal(await holdBtn.evaluate(el => document.activeElement === el), true);
      await r.locator(pillSelector).waitFor({ state: 'visible' });
      assert.equal(
        await r.getByRole('button', { name: 'Hold', exact: true }).evaluate(el => document.activeElement === el),
        true,
        `${label}: answer choice preserved focus across ${edge} boundary`
      );
      await press(r.getByRole('button', { name: 'Hold', exact: true }));
      await r.waitFor({ state: 'detached' });
    }

    // 7c. Focus check control + uncertain network error before 4h -> focus moves to replacement Still needed? AND retry keeps operation_id!
    {
      const { root } = await control({
        method: 'for-you-still-needed-781-boundary',
        edge: '4h',
        lead_ms: 1100,
        text: `Check focus and retry op across 4h (${label})?`,
      });
      const r = row(root);
      await r.waitFor({ state: 'visible' });
      const seenOps = [];
      let failOnce = true;
      const intercept = async route => {
        const req = route.request();
        if (req.method() === 'POST' && req.postDataJSON()?.kind === 'for_you.check') {
          seenOps.push(req.postDataJSON().operation_id);
          if (failOnce) {
            failOnce = false;
            await route.abort('failed');
            return;
          }
        }
        await route.continue();
      };
      await page.route('**/api/command', intercept);
      try {
        const corner = r.locator('.for-you-check-corner');
        await corner.focus();
        await press(corner);
        await page.waitForFunction(
          sel => Boolean(document.querySelector(sel)?.querySelector('.cover-answer-status')?.textContent),
          `.for-you-list-row[data-dossier="${root}"]`
        );
        // Re-focus corner in case tap on touch didn't focus before boundary
        await corner.focus();
        const outlined = r.locator('.for-you-still-needed');
        await outlined.waitFor({ state: 'visible' });
        assert.equal(
          await outlined.evaluate(el => document.activeElement === el),
          true,
          `${label}: focus moved from the corner to the replacement Still needed?`
        );
        await press(outlined);
        await r.waitFor({ state: 'detached' });
        assert.equal(seenOps.length, 2);
        assert.ok(seenOps[0]);
        assert.equal(seenOps[1], seenOps[0], `${label}: retry after 4h redraw reused exact operation_id`);
      } finally {
        await page.unroute('**/api/command', intercept);
      }
    }
    {
      const { root } = await control({
        method: 'for-you-still-needed-781-boundary',
        edge: '24h',
        lead_ms: 850,
        text: `Check focus across 24h (${label})?`,
      });
      const r = row(root);
      await r.waitFor({ state: 'visible' });
      await r.locator('.for-you-still-needed:not(.for-you-still-needed-aged)').focus();
      const yellow = r.locator('.for-you-still-needed-aged');
      await yellow.waitFor({ state: 'visible' });
      assert.equal(
        await yellow.evaluate(el => document.activeElement === el),
        true,
        `${label}: focus moved from outlined Still needed? to yellow Still needed?`
      );
      await press(yellow);
      await r.waitFor({ state: 'detached' });
    }

    // 7d. Newer Ask arriving in the same dossier with reversed options [Approve, Hold] moves focus to stable .for-you-dossier, NOT "Approve"!
    {
      const { root } = await control({
        method: 'for-you-still-needed-781-boundary',
        edge: '4h',
        lead_ms: 60_000,
        options: ['Hold', 'Approve'],
        text: `Initial dossier Ask (${label})?`,
      });
      const r = row(root);
      await r.waitFor({ state: 'visible' });
      const holdFirst = r.getByRole('button', { name: /Hold/ });
      await holdFirst.focus();
      assert.equal(await holdFirst.evaluate(el => document.activeElement === el), true);

      await control({
        method: 'for-you-still-needed-781-replace-ask',
        root,
        options: ['Approve', 'Hold'],
        text: `Replacement dossier Ask (${label})?`,
      });
      await r.getByText(`Replacement dossier Ask (${label})?`).waitFor();
      assert.equal(
        await r.locator('a.for-you-dossier').evaluate(el => document.activeElement === el),
        true,
        `${label}: replacement Ask in same dossier focuses stable dossier navigation link, never committing choice`
      );
      await press(r.getByRole('button', { name: /Approve/ }));
      await r.locator('.agent-card-wait-source').filter({ hasText: `Initial dossier Ask (${label})?` }).waitFor();
      await press(r.getByRole('button', { name: /Hold/ }));
      await r.waitFor({ state: 'detached' });
    }

    assert.deepEqual(pageErrors, []);
    reports.push({
      label,
      width,
      scheme,
      look,
      checked: checkCommands.length,
      boundaryFocusPreserved: true,
      retryOperationPreserved: true,
      status: 'passed',
    });
    await context.close();
  } finally {
    await browser.close();
    child.stdin.end();
    assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  }
}

await writeFile(join(output, 'report.json'), JSON.stringify({ reports }, null, 2) + '\n');
