import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const [output, engine = 'chromium', mode = 'candidate'] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/type_setting_board.py', join(output, 'board')]);
const exited = once(fixture, 'exit');
const lines = createInterface({ input: fixture.stdout })[Symbol.asyncIterator]();
let errors = '', browser;
fixture.stderr.on('data', chunk => { errors += chunk; });
const report = { engine, mode, openings: [], pageErrors: [] };
const typography = locator => locator.evaluate(el => {
  const style = getComputedStyle(el);
  return { family: style.fontFamily, size: style.fontSize, weight: style.fontWeight,
    line: style.lineHeight, caps: style.textTransform, clamp: style.webkitLineClamp };
});

try {
  const ready = await lines.next();
  assert.equal(ready.done, false, errors);
  const { origin, ask, title } = JSON.parse(ready.value);
  const browserType = (await import(process.env.AIM_PLAYWRIGHT_CORE))[engine];
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const width of [1280, 390]) for (const colorScheme of ['light', 'dark']) {
    if (process.env.AIM_TYPE_CASE && process.env.AIM_TYPE_CASE !== `${width}-${colorScheme}`) continue;
    const mobile = width === 390;
    const context = await browser.newContext({ viewport: { width, height: 900 },
      colorScheme, isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce' });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      const pageErrors = [], fontRequests = [];
      let navigating = false;
      page.on('pageerror', error => pageErrors.push({ message: error.message, navigating }));
      page.on('request', request => {
        if (request.resourceType() === 'font') fontRequests.push(new URL(request.url()));
      });
      const go = async path => {
        navigating = true;
        try { await page.goto(origin + '/?' + path); } finally { navigating = false; }
        await page.locator('body[data-ready=true]').waitFor();
      };
      const shot = async (target, type, surface) => {
        if (engine === 'chromium' && mode === 'candidate') {
          await target.screenshot({ path: join(output, `${width}-${colorScheme}-${type}-${surface}.png`) });
        }
      };
      const setting = async (group, name) => {
        await go('topic=choices');
        const rail = page.locator('#rail-open');
        if (mobile && await rail.getAttribute('aria-expanded') !== 'true') await rail.tap();
        const choice = page.getByRole('group', { name: group, exact: true }).getByRole('button', { name, exact: true });
        await (mobile ? choice.tap() : choice.click());
        assert.equal(await choice.getAttribute('aria-pressed'), 'true');
        if (mobile) await page.locator('#rail-backdrop').tap({ position: { x: width - 10, y: 490 } });
      };
      const cold = async (type, pass) => {
        const timing = page.waitForRequest(request => {
          if (request.method() !== 'POST' || new URL(request.url()).pathname !== '/api/command') return false;
          const data = request.postDataJSON();
          return data.kind === 'performance.record' && data.args.records.some(
            row => row.kind === 'topic_open' && row.opening === 'cold' && row.topic_id === 'target');
        });
        await go('topic=target');
        await page.locator('#messages .dev-release-charts').waitFor();
        const recorded = (await timing).postDataJSON().args.records.find(
          row => row.kind === 'topic_open' && row.opening === 'cold' && row.topic_id === 'target');
        const reads = recorded.reads.filter(read => ['bootstrap', 'topic_opening'].includes(read.view));
        assert.ok(reads.length > 0 && Number.isFinite(recorded.first_card_ms));
        assert.ok(reads.every(read => Number.isFinite(read.end_ms)));
        report.openings.push({ width, colorScheme, type, pass, firstCardMs: recorded.first_card_ms,
          afterReadsMs: recorded.first_card_ms - Math.max(...reads.map(read => read.end_ms)) });
      };
      const expectedTypes = mode === 'control' ? ['System'] : ['System', 'Terminal', 'Editorial'];
      let systemChoice;
      for (const type of expectedTypes) {
        if (type !== 'System') await setting('Type', type);
        const priorFontCount = fontRequests.length;
        await cold(type, 1);
        await cold(type, 2);
        assert.equal(await page.locator('html').getAttribute('data-type'), type === 'System' ? null : type.toLowerCase());
        const chart = page.locator('#messages .dev-release-charts');
        assert.equal(await chart.locator('figure').count(), 2);
        await shot(chart, type, 'chart');
        if (type !== 'Editorial') assert.equal(fontRequests.length, priorFontCount, `${type} downloads a font`);

        await go('topic=choices');
        const cover = page.locator('#messages .dossier-cover').filter({ hasText: 'field team' }).first();
        const lede = cover.locator('[data-cover-stands-title]');
        const subject = page.locator('#topic-title');
        const choice = page.getByRole('button', { name: /Morning/ }).first();
        const name = page.locator('#messages .stack-name').filter({ hasText: title }).first();
        await lede.waitFor();
        await name.waitFor();
        await choice.waitFor();
        const ledeType = await typography(lede);
        const choiceType = await typography(choice);
        if (type === 'System') systemChoice = choiceType;
        if (type === 'Terminal') {
          for (const target of [lede, name, subject, choice]) {
            assert.equal((await typography(target)).size, '13px');
            assert.match((await typography(target)).family, /ui-monospace/);
          }
          assert.equal(ledeType.line, '19.5px');
          assert.equal(ledeType.weight, '700');
          assert.equal(ledeType.caps, 'none');
          assert.match(await lede.evaluate(el => getComputedStyle(el, '::before').content), /●/);
        }
        if (type === 'Editorial') {
          await page.evaluate(() => document.fonts.ready);
          assert.match(ledeType.family, /Newsreader/);
          assert.equal(ledeType.size, mobile ? '18px' : '20px');
          assert.equal((await typography(subject)).size, '26px');
          assert.deepEqual(choiceType, systemChoice);
          const waitChip = cover.getByText('Waits on you', { exact: true }).first();
          assert.doesNotMatch((await typography(waitChip)).family, /Newsreader/);
          assert.equal(ledeType.clamp, '2');
          assert.equal((await typography(cover.locator('.cover-stands-body').first())).clamp, '3');
          assert.ok(await page.evaluate(() => [...document.fonts].some(face => face.family === 'Newsreader' && face.status === 'loaded')));
        }
        await shot(cover, type, 'choices');
        if (type === 'Terminal') {
          const dossier = page.locator(`#messages [data-dossier="${ask}"]`);
          const record = dossier.getByRole('button', { name: 'Record', exact: true });
          await (mobile ? record.tap() : record.click());
          assert.equal(await record.getAttribute('aria-expanded'), 'true');
          const row = dossier.locator('.message-card:has(> .stack-record-row):not(.lit)').first();
          await row.waitFor();
          const material = await row.evaluate(el => {
            const style = getComputedStyle(el);
            return [style.backgroundColor, style.borderInlineStartWidth, style.paddingInlineStart, style.borderRadius, style.boxShadow];
          });
          assert.deepEqual(material, ['rgba(0, 0, 0, 0)', '1px', '10px', '4px', 'none']);
        }
        if (engine === 'chromium' && mode === 'candidate') {
          // The product caps a saved name at 200 characters. Stress the same tab's layout at 300 in the preview only.
          const words = name.locator('.stack-name-text').first();
          const label = await words.count() ? words : name;
          const length = await label.evaluate(el => {
            const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
            for (let text = walker.nextNode(); text; text = walker.nextNode()) {
              if (text.length >= 190) {
                text.data = (text.data + ' ' + text.data).slice(0, 300);
                return text.length;
              }
            }
            return 0;
          });
          assert.equal(length, 300);
          await shot(name, type, 'long-title');
        }

        await go('topic=choices&message=' + ask);
        await page.locator('#source-body').waitFor();
        if (type === 'Terminal') {
          const field = page.locator('#writing-body');
          await field.waitFor();
          assert.equal((await typography(field)).size, '13px');
          assert.match(await field.locator('..').evaluate(el => getComputedStyle(el, '::before').content), /❯/);
        }
        await go('cards=type-notebook');
        const notebook = page.locator('#deck-page .deck-opening');
        await notebook.waitFor();
        if (type === 'Terminal') assert.equal((await typography(notebook)).size, '13px');
        if (type === 'Editorial') {
          await page.evaluate(() => document.fonts.ready);
          assert.equal((await typography(notebook)).size, '16px');
          assert.match((await typography(notebook)).family, /Newsreader/);
        }
        await shot(page.locator('#deck-page'), type, 'notebook');
        if (type !== 'Editorial') assert.equal(fontRequests.length, priorFontCount);
      }
      if (mode === 'candidate') {
        assert.ok(fontRequests.length > 0 && fontRequests.every(url => url.origin === origin && /newsreader.*\.woff2$/.test(url.pathname)));
        await setting('Look', 'Paper');
        await go('topic=choices&page=type-notebook');
        const paperNotebook = page.locator('#notebook-sheet-dialog .deck-opening');
        await paperNotebook.waitFor();
        assert.equal(await page.locator('html').getAttribute('data-look'), 'paper');
        const paperType = await typography(paperNotebook);
        assert.equal(paperType.size, '16px');
        assert.match(paperType.family, /Newsreader/);
        await setting('Look', 'Bookends');
        await setting('Type', 'System');
        await cold('System-return', 1);
        assert.equal(await page.locator('html').getAttribute('data-type'), null);
      }
      report.pageErrors.push({ width, colorScheme, errors: pageErrors });
      const failures = engine === 'webkit' ? pageErrors.filter(({ message, navigating }) =>
        message !== 'ResizeObserver loop completed with undelivered notifications.'
          && !(navigating && message.endsWith('/api/view due to access control checks.'))) : pageErrors;
      assert.deepEqual(failures, []);
    } finally {
      await context.close();
    }
  }
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
} finally {
  try { await browser?.close(); } finally { fixture.stdin.end(); await exited; }
}
