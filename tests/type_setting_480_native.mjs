import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { watchNavigation } from './fixtures/type_navigation.mjs';
import { checkWordSpacing, compareType, freshOpening, paintedFamily, typeGrid, typeSamples } from './fixtures/instrument_sans.mjs';

const [output, engine = 'chromium', mode = 'candidate'] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/type_setting_board.py', join(output, 'board')]);
const exited = once(fixture, 'exit');
const lines = createInterface({ input: fixture.stdout })[Symbol.asyncIterator]();
let errors = '', browser;
fixture.stderr.on('data', chunk => { errors += chunk; });
const report = { engine, mode, openings: [], fresh: [], grid: [], searches: [], navigations: [], pageErrors: [] };
const typography = locator => locator.evaluate(el => {
  const style = getComputedStyle(el);
  return { family: style.fontFamily, size: style.fontSize, weight: style.fontWeight,
    line: style.lineHeight, caps: style.textTransform, clamp: style.webkitLineClamp,
    tracking: style.letterSpacing, variant: style.fontVariantCaps };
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
    const options = { viewport: { width, height: 900 },
      colorScheme, isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce' };
    for (let pass = 1; pass <= Number(process.env.AIM_TYPE_FRESH_RUNS ?? 2); pass++) {
      const pair = mode === 'control' ? [''] : ['', 'instrument-sans'];
      for (const type of pass % 2 ? pair : pair.reverse())
        report.fresh.push({ width, colorScheme, ...await freshOpening(browser, options, origin, type, pass) });
    }
    let context, page;
    try {
      const pageErrors = [], fontRequests = [], external = [];
      let navigate;
      // Browsers may report old cached faces as requests on the next page.
      // Carry just the saved preferences across a switch, leaving the HTTP cache behind.
      const reopen = async () => {
        const storageState = await context?.storageState();
        await context?.close();
        context = await browser.newContext({ ...options, storageState });
        page = await context.newPage();
        page.setDefaultTimeout(12000);
        navigate = watchNavigation(page, engine, origin, pageErrors);
        page.on('request', request => {
          const url = new URL(request.url());
          if (url.protocol.startsWith('http') && url.origin !== origin) external.push(url.origin);
          if (request.resourceType() === 'font') fontRequests.push(url);
        });
      };
      await reopen();
      const go = async path => {
        const counts = await navigate(origin + '/?' + path);
        report.navigations.push({ width, colorScheme, path, ...counts });
        await page.locator('body[data-ready=true]').waitFor();
      };
      const shot = async (target, type, surface) => {
        if (engine === 'chromium' && mode === 'candidate') {
          await target.screenshot({ path: join(output, `${width}-${colorScheme}-${type}-${surface}.png`) });
        }
      };
      const choiceKey = name => name === 'System' ? '' : name.toLowerCase().replace(' ', '-');
      const checkType = async key => {
        const uiFace = key === 'instrument-sans';
        assert.equal(await page.locator('html').getAttribute('data-type'), uiFace ? null : key);
        assert.equal(await page.locator('html').getAttribute('data-ui-type'), uiFace ? key : null);
      };
      const setting = async (group, name) => {
        await go('topic=choices');
        const press = target => mobile ? target.tap() : target.click();
        const rail = page.locator('#rail-open');
        if (mobile && await rail.getAttribute('aria-expanded') !== 'true') await rail.tap();
        await press(page.locator('#settings-open'));
        const dialog = page.locator('#settings-dialog');
        const section = group === 'Type' ? 'Reading' : 'Appearance';
        const checkSearch = async when => {
          const back = dialog.locator('.settings-back');
          if (await back.isVisible()) await press(back);
          const terms = ['typeface', 'monospace', 'serif'];
          if (mode !== 'control') terms.push(...expectedTypes);
          const hint = await dialog.locator('#pref-type').textContent();
          const hit = dialog.locator('.settings-results button').filter({ has: page.locator('strong', { hasText: /^Type$/ }) });
          for (const term of terms) {
            await dialog.locator('input[type=search]').fill(term);
            assert.equal(await hit.count(), 1, term + ' ' + when + ' selecting ' + name);
            assert.equal(await hit.locator('span').innerText(), hint);
          }
          await press(hit);
          assert.ok(await dialog.locator('[data-pref=type].settings-match').isVisible());
          report.searches.push({ width, colorScheme, name, when, terms, hint });
        };
        if (group === 'Type') await checkSearch('before');
        else await press(dialog.locator('[data-section="' + section + '"]'));
        const controls = dialog.getByRole('group', { name: group, exact: true });
        const choice = controls.getByRole('button', { name, exact: true });
        const beforeChoice = fontRequests.length;
        await press(choice);
        assert.equal(await choice.getAttribute('aria-pressed'), 'true');
        if (group === 'Type' && mode !== 'control') {
          const selected = name === 'Instrument Sans';
          await page.evaluate(() => document.fonts.ready);
          await checkType(choiceKey(name) || null);
          if (selected || name === 'System') assert.equal((await page.evaluate(paintedFamily)).distinct, selected);
          const widths = colorScheme === 'light' ? (mobile ? [320, 375, 390, 440, 441] : [1280, 1440]) : [width];
          for (const size of widths) {
            await page.setViewportSize({ width: size, height: 900 });
            report.grid.push({ width: size, colorScheme, name, geometry: await typeGrid(controls, size) });
          }
          await page.setViewportSize(options.viewport);
          if (name === 'Instrument Sans') {
            assert.equal(await dialog.locator('#pref-type').innerText(), 'A clean sans with more character');
            await shot(dialog, name, 'settings');
          }
        }
        if (group === 'Type') await checkSearch('after');
        await press(dialog.locator('.settings-close:visible'));
        if (mobile && await page.locator('#rail-close').isVisible()) await page.locator('#rail-close').tap();
        return beforeChoice;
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
      const expectedTypes = mode === 'control' ? ['System', 'Terminal', 'Editorial'] : ['System', 'Instrument Sans', 'Terminal', 'Editorial'];
      let systemChoice, systemSamples;
      for (const type of expectedTypes) {
        const priorFontCount = type === 'System' ? fontRequests.length : await setting('Type', type);
        if (type !== 'System') await reopen();
        await cold(type, 1);
        await cold(type, 2);
        const key = choiceKey(type) || null;
        await checkType(key);
        assert.equal(await page.evaluate(() => localStorage.getItem('theseus-type')), key);
        const chart = page.locator('#messages .dev-release-charts');
        assert.equal(await chart.locator('figure').count(), 2);
        await shot(chart, type, 'chart');
        if (type === 'System' || type === 'Terminal') assert.equal(fontRequests.length, priorFontCount, `${type} downloads a font`);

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
        await checkWordSpacing(page, type === 'Instrument Sans');
        if (type === 'System') {
          systemChoice = choiceType;
          systemSamples = { ...await typeSamples(page), lede: ledeType, choice: choiceType, subject: await typography(subject) };
        }
        if (type === 'Instrument Sans') {
          compareType(systemSamples, { ...await typeSamples(page), lede: ledeType, choice: choiceType, subject: await typography(subject) });
          const weights = await page.evaluate(async () => {
            const statuses = [];
            for (const style of ['normal', 'italic']) for (const weight of [400, 550, 700])
              for (const glyph of ['A', 'č']) {
                const faces = await document.fonts.load(style + ' ' + weight + ' 16px "Instrument Sans"', glyph);
                statuses.push(faces.length > 0 && faces.every(face => face.status === 'loaded'));
              }
            return statuses;
          });
          assert.ok(weights.every(Boolean));
          const sources = new Set(fontRequests.map(url => url.pathname.split('/').at(-1)));
          for (const subset of ['latin', 'latin-ext']) for (const style of ['normal', 'italic'])
            assert.ok(sources.has(`instrument-sans-${subset}-${style}.woff2`));
          assert.ok((await page.evaluate(paintedFamily)).distinct, 'the selected face still paints as system-ui');
        }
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
          assert.equal((await typography(subject)).size, mobile ? '24px' : '26px');
          assert.deepEqual(choiceType, systemChoice);
          const waitChip = cover.locator('.cover-wait-author').first();
          assert.doesNotMatch((await typography(waitChip)).family, /Newsreader/);
          assert.equal(ledeType.clamp, '2');
          assert.doesNotMatch((await typography(cover.locator('.cover-wait-question').first())).family, /Newsreader/);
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
          assert.equal((await typography(field)).size, mobile ? '16px' : '13px');
          assert.match(await field.locator('..').evaluate(el => getComputedStyle(el, '::before').content), /❯/);
        }
        await go('cards=type-notebook&view=cards');
        const notebook = page.locator('#deck-page .deck-opening');
        await notebook.waitFor();
        if (type === 'Terminal') assert.equal((await typography(notebook)).size, '13px');
        if (type === 'Editorial') {
          await page.evaluate(() => document.fonts.ready);
          assert.equal((await typography(notebook)).size, '16px');
          assert.match((await typography(notebook)).family, /Newsreader/);
        }
        await shot(page.locator('#deck-page'), type, 'notebook');
        if (type === 'Instrument Sans') assert.match((await typography(notebook)).family, /Instrument Sans/);
        const requested = fontRequests.slice(priorFontCount);
        if (type === 'System' || type === 'Terminal') assert.equal(requested.length, 0);
        else {
          const family = type === 'Editorial' ? 'newsreader' : 'instrument-sans';
          assert.ok(requested.length && requested.every(url => url.origin === origin &&
            url.pathname.includes('/fonts/' + family + '/') && url.pathname.endsWith('.woff2')));
        }
      }
      if (mode === 'candidate') {
        await setting('Look', 'Paper');
        await go('topic=choices&page=type-notebook');
        const sheet = page.locator('#notebook-sheet-dialog[open]');
        await sheet.getByRole('button', { name: /^Edit page title:/ }).waitFor();
        const press = target => mobile ? target.tap() : target.click();
        await press(sheet.locator('button.notebook-menu'));
        await press(page.locator('.notebook-palette [data-notebook-action="cards"]'));
        const paperNotebook = sheet.locator('.deck-opening');
        await paperNotebook.waitFor();
        assert.equal(await page.locator('html').getAttribute('data-look'), 'paper');
        const paperType = await typography(paperNotebook);
        assert.equal(paperType.size, '16px');
        assert.match(paperType.family, /Newsreader/);
        await setting('Look', 'Bookends');
        await setting('Type', 'System');
        await reopen();
        const beforeReturn = fontRequests.length;
        await cold('System-return', 1);
        await checkType(null);
        assert.equal(await page.evaluate(() => localStorage.getItem('theseus-type')), null);
        await checkWordSpacing(page, false);
        await go('topic=choices');
        const cover = page.locator('#messages .dossier-cover').filter({ hasText: 'field team' }).first();
        assert.deepEqual({ ...await typeSamples(page), lede: await typography(cover.locator('[data-cover-stands-title]')),
          choice: await typography(page.getByRole('button', { name: /Morning/ }).first()),
          subject: await typography(page.locator('#topic-title')) }, systemSamples);
        assert.equal(fontRequests.length, beforeReturn);
      }
      assert.deepEqual(external, []);
      report.pageErrors.push({ width, colorScheme, errors: pageErrors });
      assert.deepEqual(pageErrors, []);
    } finally {
      await context?.close();
    }
  }
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
} finally {
  try { await browser?.close(); } finally { fixture.stdin.end(); await exited; }
}
