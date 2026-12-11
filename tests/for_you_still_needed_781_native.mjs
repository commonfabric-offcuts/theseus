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

    // 1. Fresh (< 4h) Ask: quiet ✕ in top-right corner, no Still needed? pill, no footer ✕
    const freshRow = row(ids.fresh);
    await freshRow.scrollIntoViewIfNeeded();
    const freshGeom = await freshRow.evaluate(el => {
      const card = el.querySelector('.agent-card-wait-row').getBoundingClientRect();
      const meta = el.querySelector('.agent-card-wait-meta').getBoundingClientRect();
      const time = el.querySelector('.agent-card-wait-meta time').getBoundingClientRect();
      const source = el.querySelector('.agent-card-wait-source').getBoundingClientRect();
      const corner = el.querySelector('.for-you-check-corner');
      const box = corner?.getBoundingClientRect();
      return {
        hasCorner: Boolean(corner),
        text: corner?.textContent,
        aria: corner?.getAttribute('aria-label'),
        hasPill: Boolean(el.querySelector('.for-you-still-needed')),
        hasDismiss: Boolean(el.querySelector('.for-you-dismiss')),
        box: box ? { x: box.x, y: box.y, width: box.width, height: box.height } : null,
        topRight: Boolean(box && box.x >= time.right - 2 && box.x + box.width <= card.right + 2 && box.y <= meta.bottom),
        noOverlapTime: Boolean(box && (box.x >= time.right - 1)),
        noOverlapWords: Boolean(box && (box.y + box.height <= source.top + 3)),
      };
    });
    assert.equal(freshGeom.hasCorner, true, `${label}: fresh Ask has corner ✕`);
    assert.equal(freshGeom.text, '✕');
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

    // 4. Day-old "To accept" preview: ONLY plain ✕ in footer, no Still needed? pill, no corner ✕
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

    assert.deepEqual(pageErrors, []);
    reports.push({ label, width, scheme, look, checked: checkCommands.length, status: 'passed' });
    await context.close();
  } finally {
    await browser.close();
    child.stdin.end();
    assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  }
}

await writeFile(join(output, 'report.json'), JSON.stringify({ reports }, null, 2) + '\n');
