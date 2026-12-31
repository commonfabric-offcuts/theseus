import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { once } from 'node:events';

const [output, engine = 'chromium', scale = 'small', chartMode = 'legacy'] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine) && ['small', 'large'].includes(scale) &&
  ['legacy', 'schema', 'audit', 'audit-partial', 'forecast', 'forecast-short', 'forecast-sparse', 'forecast-sparse-short',
    'forecast-waits', 'forecast-person', 'forecast-terminal', 'calendar-day', 'day-waiting', 'day-promises', 'lead-split',
    'rollback'].includes(chartMode));
const terminal = chartMode === 'forecast-terminal' || process.env.AIM_RELEASE_CHART_TYPE === 'terminal';
await mkdir(output, { recursive: true });
const browserType = (await import(process.env.AIM_PLAYWRIGHT_CORE))[engine];
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/release_chart_board.py', join(output, 'board'), scale, chartMode]);
const exit = once(fixture, 'exit');
const lines = createInterface({ input: fixture.stdout })[Symbol.asyncIterator]();
let errors = '';
fixture.stderr.on('data', chunk => { errors += chunk; });
const report = { engine, scale, chartMode, cases: [] };
let browser;

async function checkSchema(page, gap, lead, { width, colorScheme, forcedColors }) {
  const legend = gap.locator('.release-chart-schema-legend');
  assert.deepEqual(await legend.locator(':scope > span').allTextContents(), ['Schema step', 'No schema step']);
  assert.equal(await lead.locator('.release-chart-schema-legend').count(), 0);
  const schemaPatterns = await gap.locator('pattern').evaluateAll(patterns => patterns.map(pattern => ({
    height: pattern.getAttribute('height'),
    transform: pattern.getAttribute('patternTransform'),
    line: pattern.querySelector('path').getAttribute('d'),
  })));
  const horizontal = { height: '3', transform: null, line: 'M0 1.5H3' };
  assert.deepEqual(schemaPatterns, [horizontal, horizontal], 'the bars and legend use the same horizontal stripes');
  assert.equal(await lead.locator('pattern').getAttribute('patternTransform'), 'rotate(45)');
  const keyTops = await legend.locator(':scope > span').evaluateAll(keys => keys.map(key => key.getBoundingClientRect().top));
  assert.equal(keyTops[0], keyTops[1], 'both schema keys fit on one line');
  const step = gap.locator('[data-release="153"]');
  const steady = gap.locator('[data-release="154"]');
  const neutral = gap.locator('[data-release="155"]');
  assert.match(await step.getAttribute('aria-label'), / · Schema step$/);
  assert.match(await steady.getAttribute('aria-label'), / · No schema step$/);
  assert.doesNotMatch(await neutral.getAttribute('aria-label'), /schema step/i);
  assert.equal(await neutral.locator('.release-chart-schema-neutral').count(), 1);
  assert.equal(await steady.locator('.release-chart-schema-hatching').count(), 0);
  const paints = await gap.evaluate(chart => {
    const styles = selector => getComputedStyle(chart.querySelector(selector));
    const palette = document.createElement('span');
    palette.style.color = 'CanvasText';
    palette.style.backgroundColor = 'Canvas';
    chart.append(palette);
    const { color: systemInk, backgroundColor: systemCanvas } = getComputedStyle(palette);
    palette.remove();
    const hatch = styles('[data-release="153"] .release-chart-schema-hatching');
    const step = styles('[data-release="153"] .release-chart-schema-step');
    const steady = styles('[data-release="154"] .release-chart-schema-steady');
    const neutral = styles('[data-release="155"] .release-chart-schema-neutral');
    const stripe = styles('.release-chart-schema-stripe');
    return {
      forced: matchMedia('(forced-colors: active)').matches,
      hatch: hatch.fill, step: step.fill, steady: steady.fill, neutral: neutral.fill,
      outline: step.stroke, stripe: stripe.stroke, systemInk, systemCanvas,
    };
  });
  assert.equal(paints.forced, forcedColors === 'active');
  assert.match(paints.hatch, /url\(/, 'SVG hatching survives forced colors');
  assert.notEqual(paints.step, paints.steady, 'the hatched and solid interiors are distinguishable');
  assert.equal(paints.stripe, paints.outline);
  assert.notEqual(paints.stripe, paints.step);
  assert.notEqual(paints.neutral, paints.steady);
  if (paints.forced) {
    assert.equal(paints.step, paints.systemCanvas);
    assert.equal(paints.steady, paints.systemInk);
  }
  if (width === 390) await step.tap();
  else await step.focus();
  await gap.locator('.chart-readout').filter({ hasText: / · Schema step$/ }).waitFor();
  await gap.screenshot({ path: join(output, `${width}-${colorScheme}-${forcedColors}-schema.png`) });
  if (width === 1280) {
    await page.locator('#messages .dev-release-charts').screenshot({
      path: join(output, `${width}-${colorScheme}-${forcedColors}-schema-and-audit.png`),
    });
  }
  return paints;
}

async function checkRollback(charts, width, colorScheme, surface) {
  const figures = charts.locator('figure');
  await figures.nth(1).waitFor();
  assert.equal(await figures.count(), 2);
  const readings = [];
  for (const [index, plot] of ['gap', 'lead'].entries()) {
    const card = figures.nth(index);
    const label = 'Rollback of Release 1585 to Release 1584';
    const mark = card.getByRole('button', { name: new RegExp(label) });
    const tick = mark.locator('.release-chart-rollback');
    assert.equal(await tick.count(), 1, surface + ' ' + plot + ' rollback marker');
    assert.equal(await tick.textContent(), '↶ 1586');
    const fill = await tick.evaluate(element => getComputedStyle(element).fill);
    const usual = await card.locator('[data-release] .chart-label').first().evaluate(element => getComputedStyle(element).fill);
    if (surface === 'pin') {
      // A shadow tree does not inherit the original page's :root palette.
      const expected = await card.evaluate(node => {
        const sample = document.createElement('span');
        sample.style.color = 'var(--chart-forecast)';
        node.append(sample);
        const color = getComputedStyle(sample).color;
        sample.remove();
        return color;
      });
      assert.equal(fill, expected, 'pinned marker uses the chart highlight');
    }
    assert.notEqual(fill, usual, surface + ' ' + plot + ' marker distinguishes a rollback');
    await card.evaluate(node => node.scrollIntoView({ block: 'center' }));
    if (width === 390) await mark.tap();
    else await mark.hover();
    const readout = card.locator('.chart-readout').filter({ hasText: label });
    await readout.waitFor();
    readings.push({ plot, fill, text: await readout.textContent() });
    await card.screenshot({ path: join(output, `${width}-${colorScheme}-${surface}-${plot}.png`) });
  }
  return readings;
}

try {
  const line = await lines.next();
  assert.equal(line.done, false, errors);
  const facts = JSON.parse(line.value);
  report.unrelated = { dossiers: facts.unrelated_dossiers, pages: facts.unrelated_pages };
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  const variants = chartMode === 'schema'
    ? ['none', 'active'].flatMap(colors => [[1280, 'light', colors], [390, 'dark', colors]])
    : scale === 'large' ? Array.from({ length: 4 }, () => [1280, 'light'])
      : [1280, 390].flatMap(width => ['light', 'dark'].map(theme => [width, theme]));
  for (const [width, colorScheme, forcedColors] of variants) {
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme, forcedColors,
      reducedMotion: 'reduce', isMobile: phone, hasTouch: phone, locale: 'en-US',
      timezoneId: chartMode === 'lead-split' ? 'America/Los_Angeles' : 'UTC' });
    try {
      const page = await context.newPage(), requests = [], pageErrors = [];
      if (chartMode === 'lead-split' && colorScheme === 'light') {
        await page.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      }
      function observe(view) {
        view.setDefaultTimeout(10000);
        view.on('pageerror', error => pageErrors.push(error.message));
        view.on('request', request => {
          const path = new URL(request.url()).pathname;
          if (path === '/api/view') requests.push(request.postDataJSON().name);
          if (path === '/interactive-html') requests.push(path);
        });
      }
      observe(page);
      if (terminal && chartMode === 'day-waiting') {
        await page.addInitScript(() => localStorage.setItem('theseus-type', 'terminal'));
      }
      if (chartMode === 'calendar-day') {
        await page.addInitScript(() => { Date.now = () => Date.UTC(2026, 11, 6, 8); });
      }
      await page.addInitScript(({ root, releaseCount }) => {
        const observer = new MutationObserver(() => {
          const card = document.querySelector(`#messages .message-card[data-id="${root}"]`);
          const plotted = document.querySelectorAll('#messages .dev-release-charts figure [data-release]').length;
          if (!card?.getClientRects().length || plotted !== 2 * releaseCount) return;
          observer.disconnect();
          requestAnimationFrame(() => requestAnimationFrame(() => { window.firstChartCard = performance.now(); }));
        });
        observer.observe(document, { childList: true, subtree: true, attributes: true });
      }, { root: facts.root, releaseCount: facts.release_count });
      await page.goto(facts.origin + '/?topic=target');
      const cover = page.locator('#messages .dev-release-charts');
      await cover.waitFor();
      await page.waitForFunction(() => Number.isFinite(window.firstChartCard));
      const firstCardMs = await page.evaluate(() => window.firstChartCard);
      const cards = cover.locator('figure');
      assert.equal(await cards.count(), 2);
      const gap = cards.first(), lead = cards.nth(1);
      if (chartMode === 'rollback') {
        const today = await checkRollback(cover, width, colorScheme, 'today');
        await cover.screenshot({ path: join(output, `${width}-${colorScheme}-rollback.png`) });
        // Leave Today open so navigation cannot interrupt its pending commands.
        const clew = await context.newPage();
        observe(clew);
        await clew.goto(facts.origin + '/clew/?topic=target');
        const pinned = clew.locator('#open-pins');
        if (phone) await pinned.tap();
        else await pinned.click();
        const charts = clew.locator('#pins-gallery .pin-chart .dev-release-charts');
        await charts.waitFor();
        await clew.waitForFunction(() => Boolean(
          document.querySelector('#pins-gallery .pin-chart')?.shadowRoot?.querySelector('link')?.sheet));
        const pin = await checkRollback(charts, width, colorScheme, 'pin');
        assert.ok(!requests.includes('releases') && !requests.includes('/interactive-html'), JSON.stringify(requests));
        assert.deepEqual(pageErrors, []);
        report.cases.push({ width, colorScheme, firstCardMs, requests, today, pin });
        continue;
      }
      if (terminal && chartMode !== 'day-waiting') {
        if (phone) await page.locator('#rail-open').tap();
        await page.getByRole('group', { name: 'Type', exact: true }).getByRole('button', { name: 'Terminal' }).click();
        if (phone) await page.locator('#rail-close').tap();
        assert.equal(await page.locator('html').getAttribute('data-type'), 'terminal');
      }
      if (chartMode === 'lead-split') {
        const plot = lead.locator('.release-lead-plot');
        assert.equal(await page.locator('html').getAttribute('data-look'), colorScheme === 'light' ? 'paper' : null);
        await plot.waitFor();
        assert.equal(await plot.locator('[data-release]').count(), 12);
        assert.equal(await gap.locator('.release-lead-bar').count(), 0);
        assert.deepEqual(await lead.locator('.release-lead-legend > span').allTextContents(),
          ['Building (to freeze)', 'Waiting to land (review, checks, gate)', 'Split unknown']);
        const outlier = plot.locator('[data-release="578"]');
        assert.equal(await outlier.locator('.release-lead-break').textContent(), '⫽');
        assert.equal(await outlier.locator('.chart-value').textContent(), '14 h 21');
        assert.equal(await outlier.locator('.release-chart-round-count').textContent(), '2');
        assert.equal(await plot.locator('.release-lead-break').count(), 1);
        assert.equal(await plot.locator('[data-release="585"] .release-lead-unknown').textContent(), '?');
        const widths = await lead.locator('.release-chart-scroll').evaluate(scroller =>
          ({ viewport: scroller.clientWidth, plot: scroller.querySelector('svg').getBoundingClientRect().width }));
        assert.ok(widths.plot >= widths.viewport - 1);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        if (phone) await outlier.tap();
        else await outlier.click();
        const label = await lead.locator('.chart-readout').textContent();
        assert.match(label, /Building 1 h 25 · Waiting 12 h 56.*Audit: 2 rounds$/);
        assert.doesNotMatch(label, /Filed 0 min before Build/);
        assert.equal(await lead.locator('.release-lead-audit-solid').textContent(), 'Solid: passed first time');
        await lead.screenshot({ path: join(output, `${width}-${colorScheme}-578.png`) });
        const first = plot.locator('[data-release="575"]');
        if (phone) await first.tap();
        else await first.click();
        assert.match(await lead.locator('.chart-readout').textContent(),
          /Lead time 4 h 39.*Filed 3 h 44 before Build.*#686 Check the recovery · Building 20 min · Waiting 1 h 10/);
        assert.equal(await lead.locator('.release-chart-quote').getAttribute('hidden'), null);
        assert.equal(await lead.locator('.release-chart-quote').isVisible(), phone);
        await lead.screenshot({ path: join(output, `${width}-${colorScheme}-575.png`) });
        assert.deepEqual(pageErrors, []);
        report.cases.push({ width, colorScheme, firstCardMs, widths, label });
        continue;
      }
      if (chartMode === 'day-promises') {
        const day = cover.locator('.release-day-card');
        assert.equal(await day.locator('.release-day-heading').textContent(), 'Next · 3 of 9 items');
        const waiting = day.getByRole('list', { name: 'Waiting on other work' });
        assert.deepEqual(await waiting.locator('.release-day-number').allTextContents(), ['#4–9']);
        assert.deepEqual(await waiting.locator('.release-day-wait').allTextContents(), ['waits: 2, 3']);
        assert.equal(await waiting.locator('.release-day-status').count(), 0);
        assert.equal(await day.getByRole('list', { name: 'Up next' }).locator('li').count(), 3);
        const grade = gap.locator('[data-release="2"]');
        assert.match(await grade.getAttribute('aria-label'), /#10 promise: 4 min late/);
        assert.ok(await day.evaluate(card => card.scrollWidth <= card.clientWidth + 1));
        await day.screenshot({ path: join(output, `${width}-${colorScheme}-day-promises.png`) });
        await page.goto(facts.origin + '/?measurements=w');
        const measurements = page.locator('#measurements-page .tg-measure').filter({
          has: page.getByRole('heading', { name: 'Forecast accuracy' }),
        });
        await measurements.getByText('4 min late', { exact: true }).waitFor();
        assert.match(await measurements.locator('tbody').innerText(), /Release 2 · #10/);
        await measurements.screenshot({ path: join(output, `${width}-${colorScheme}-prediction-miss.png`) });
        assert.deepEqual(pageErrors, []);
        report.cases.push({ width, colorScheme, firstCardMs, predictionMiss: 4 });
        continue;
      }
      if (chartMode === 'day-waiting') {
        if (terminal) {
          const timeline = cover.locator('.release-day-timeline');
          await timeline.locator('svg text').first().waitFor();
          assert.deepEqual(await timeline.locator('svg text').evaluateAll(labels =>
            [...new Set(labels.map(label => getComputedStyle(label).fontSize))]), ['10px']);
          assert.equal(await timeline.locator('.release-day-readout').evaluate(label => getComputedStyle(label).fontSize), '13px');
        }
        for (const title of ['Waiting now', 'Up next']) {
          assert.ok(await cover.getByRole('heading', { name: title, exact: true }).isVisible(),
            `${title} has a visible heading`);
        }
        const waiting = cover.getByRole('list', { name: 'Waiting now' });
        assert.equal(await waiting.locator('.release-day-number').textContent(), '#1');
        assert.match(await waiting.locator('.release-day-overdue').textContent(), /^7 min past its .* time$/);
        assert.deepEqual(await cover.getByRole('list', { name: 'Up next' }).locator('.release-day-number').allTextContents(), ['#2', '#3']);
        assert.equal(await cover.locator('.release-day-heading').textContent(), 'Next · 2 items');
        const rows = cover.locator('.release-day-next .release-day-row');
        const labels = rows.locator('.release-day-wait');
        assert.deepEqual(await labels.allTextContents(), ['on reader', 'on worker', 'on 2']);
        assert.equal(await labels.nth(1).getAttribute('href'), null);
        const [first, , shared] = facts.waiting_asks;
        const target = ask => '?' + new URLSearchParams({ topic: ask.topic, message: ask.message });
        assert.equal(await labels.first().getAttribute('href'), target(first));
        assert.equal(await labels.first().evaluate(chip => chip.getClientRects().length), 1,
          'the overdue row keeps the recipient link in one box');
        assert.equal(await labels.last().getAttribute('href'), target(shared));
        assert.ok(!requests.includes('releases') && requests.filter(name => name === 'pipeline').length <= 1,
          JSON.stringify(requests));
        await cover.screenshot({ path: join(output, `${width}-${colorScheme}-day-waiting.png`) });
        if (phone) await labels.last().tap();
        else await labels.first().press('Enter');
        const selected = phone ? shared : first;
        await page.locator('#source-body').filter({ hasText: selected.question }).waitFor();
        assert.deepEqual(pageErrors, []);
        report.cases.push({ width, colorScheme, firstCardMs, requests, opened: selected });
        continue;
      }
      if (chartMode === 'calendar-day') {
        const date = await cover.locator('.release-chart-range').textContent();
        assert.equal(date, 'Saturday, December 5 · 5 releases');
        const audit = await lead.locator('.release-chart-audit-caption').textContent();
        assert.equal(audit, 'First pass: 4 of 5 releases that day');
        for (const card of [gap, lead]) {
          assert.deepEqual(await card.locator('[data-release]').evaluateAll(points =>
            points.map(point => Number(point.dataset.release))), [11, 12, 13, 14, 15]);
          const columns = await card.locator('.release-chart-scroll').evaluate(scroll => {
            const left = scroll.getBoundingClientRect().left;
            const releases = Array.from(scroll.querySelectorAll('[data-release]'));
            return {
              first: releases[0].getBoundingClientRect().left - left,
              last: releases.at(-1).getBoundingClientRect().right - left,
              scaleGap: scroll.nextElementSibling.getBoundingClientRect().left -
                scroll.querySelector('.chart').getBoundingClientRect().right,
              width: scroll.clientWidth,
            };
          });
          assert.ok(Math.abs(columns.first) < 1, `First release starts at ${columns.first}px`);
          assert.ok(columns.last <= columns.width + 1, 'All five releases fit');
          assert.ok(Math.abs(columns.scaleGap) < 1, `Right scale is ${columns.scaleGap}px from the plot`);
        }
        assert.equal(await cover.locator('.release-day-card').count(), 0);
        const first = gap.locator('[data-release="11"]');
        if (phone) await first.tap();
        else await first.hover();
        await gap.locator('.chart-readout').filter({ hasText: 'Release 11' }).waitFor();
        const passage = await gap.locator('.chart-readout').textContent();
        assert.match(passage, /Since previous release 5 min/);
        assert.doesNotMatch(passage, /forecast|\bmin late\b/i);
        assert.equal(await cover.locator('.release-chart-prediction-tick, .release-chart-prediction-key').count(), 0);
        const median = gap.locator('.release-chart-median');
        assert.match(await median.getAttribute('d'), /^M22 111\.33/);
        await cover.screenshot({ path: join(output, `${width}-${colorScheme}-calendar-day.png`) });
        const narrow = await cards.evaluateAll(cards => cards.map(card => {
          card.style.maxWidth = '230px';
          const scroll = card.querySelector('.release-chart-scroll');
          const newest = scroll.querySelector('[data-release="15"]').getBoundingClientRect();
          const edge = scroll.nextElementSibling.getBoundingClientRect().left;
          return { scrolls: scroll.scrollWidth > scroll.clientWidth, newestAtScale: Math.abs(newest.right - edge) < 1 };
        }));
        assert.deepEqual(narrow, Array(2).fill({ scrolls: true, newestAtScale: true }));
        assert.ok(!requests.includes('releases') && !requests.includes('/interactive-html'), JSON.stringify(requests));
        assert.deepEqual(pageErrors, []);
        report.cases.push({ width, colorScheme, date, audit, passage, firstCardMs, requests });
        continue;
      }
      const releaseCount = chartMode.startsWith('forecast-sparse') ? 1 : 40;
      for (const card of [gap, lead]) assert.equal(await card.locator('[data-release]').count(), releaseCount);
      if (chartMode === 'schema') {
        const paints = await checkSchema(page, gap, lead, { width, colorScheme, forcedColors });
        assert.ok(!requests.includes('releases') && !requests.includes('/interactive-html'), JSON.stringify(requests));
        assert.deepEqual(pageErrors, []);
        report.cases.push({ width, colorScheme, forcedColors, paints, firstCardMs, requests });
        continue;
      }
      if (chartMode === 'legacy') assert.equal(await gap.locator('.release-chart-schema-legend').count(), 0);
      const scales = () => cover.locator('.release-chart-frame').evaluateAll(frames => frames.map(frame => {
        const boxes = [...frame.querySelectorAll('.release-chart-scale')];
        const scroll = frame.querySelector('.release-chart-scroll').getBoundingClientRect();
        return {
          labels: boxes.map(box => [...box.querySelectorAll('text')].map(text => text.textContent)),
          accessible: boxes.filter(box => box.getAttribute('aria-hidden') !== 'true').map(box => box.getAttribute('aria-label')),
          positions: boxes.map(box => box.getBoundingClientRect().left),
          outside: boxes[0].getBoundingClientRect().right <= scroll.left && boxes[1].getBoundingClientRect().left >= scroll.right,
          innerTicks: frame.querySelectorAll('.release-chart-scroll .chart-tick').length,
        };
      }));
      const initialScales = await scales();
      for (const [index, scale] of initialScales.entries()) {
        const labels = index === 0 ? ['0', '30', '60'] : ['0', '60', '120'];
        assert.deepEqual(scale.labels, [labels, labels]);
        assert.deepEqual(scale.accessible, ['Minute scale, ' + labels.join(', ')]);
        assert.equal(await cards.nth(index).getByRole('img', { name: scale.accessible[0], exact: true }).count(), 1);
        assert.equal(scale.outside, true);
        assert.equal(scale.innerTicks, 0);
      }
      const scrollsSynced = () => page.waitForFunction(() => {
        const scrolls = [...document.querySelectorAll('#messages .release-chart-scroll')];
        return scrolls.length === 2 && scrolls.every(scroll => scroll.scrollLeft === scrolls[0].scrollLeft);
      });
      if (chartMode.startsWith('forecast')) {
        const count = chartMode.endsWith('-short') ? 1 : 10;
        const historySummary = releaseCount === 1 ? 'the last release' : 'the last 40 releases';
        const forecastSummary = count === 1 ? 'the next one projected' : 'the next 10 projected';
        assert.equal(await cover.locator('.release-chart-projection-summary').textContent(),
          `Dev delivery across ${historySummary}, and ${forecastSummary}.`);
        for (const card of [gap, lead]) assert.equal(await card.locator('[data-projected]').count(), count);
        const person = chartMode === 'forecast-person';
        assert.equal(await gap.locator('.release-chart-forecast-mark').count(), count - Number(person));
        assert.equal(await lead.locator('.release-chart-forecast-mark').count(), 0);
        assert.equal(await lead.locator('[data-projected] .release-chart-round-count').count(), 0);
        assert.equal(await gap.locator('.release-chart-forecast-median').count(), 1);
        assert.equal(await lead.locator('.release-chart-forecast-median').count(), 0);
        const stamp = (await gap.locator('.release-chart-forecast-stamp').textContent()).slice('Projected at '.length);
        assert.match(stamp, /^(?:[1-9]|1[0-2]):[0-5][0-9]\s[AP]M$/, 'en-US shows a 12-hour projection timestamp');
        for (const card of [gap, lead]) {
          const times = await card.locator('.release-chart-stop').evaluateAll(stops => stops.map(stop => {
            const label = [...stop.querySelectorAll('text')].filter(node => !node.hasAttribute('aria-hidden')).at(-1);
            const hit = stop.querySelector('.release-chart-hit').getBBox();
            const text = label.getBBox();
            return { value: label.textContent, fits: text.x >= hit.x && text.x + text.width <= hit.x + hit.width };
          }));
          for (const { value, fits } of times) {
            if (person && value === 'on Tony') {
              assert.ok(fits, 'The wait label fits in its column');
              continue;
            }
            assert.match(value, /^~?(?:[1-9]|1[0-2]):[0-5][0-9]$/, 'en-US axis uses the local hour without a day period');
            assert.ok(fits, value + ' fits in its column');
          }
          if (chartMode === 'forecast-terminal') {
            assert.deepEqual(times.slice(-count).slice(0, 2).map(time => time.value), ['~11:12', '~11:24']);
            const size = element => getComputedStyle(element).fontSize;
            assert.equal(await card.locator('.release-chart-forecast-label').first().evaluate(size), '9px');
            assert.equal(await card.locator('.chart-readout').evaluate(size), '13px');
          }
        }
        const first = gap.locator('[data-projected="0"]');
        const waits = chartMode === 'forecast-waits' || person;
        if (waits) {
          assert.match(await first.getAttribute('aria-label'), /about .* · waiting for the auditor's approval · projected gap 12 min/);
        } else {
          const time = chartMode === 'forecast-terminal' ? '~11:12' : '~' + stamp.replace(/\s[AP]M$/, '');
          assert.deepEqual(await first.locator('text').allTextContents(), ['#192', time]);
          assert.match(await first.getAttribute('aria-label'), /Projected · #192 Review the field notes · medium · #203 File the summary · unsized · about .* · projected gap 12 min/);
        }
        if (person) {
          const mark = gap.locator('[data-projected="1"]');
          const readout = gap.locator('.chart-readout');
          assert.match(await mark.getAttribute('aria-label'), /waiting on Tony$/);
          assert.equal(await mark.locator('.release-chart-forecast-mark').count(), 0);
          if (phone) await mark.tap();
          else await mark.hover();
          assert.equal(await readout.textContent(), 'Projected · #193 Check on the phone · waiting on Tony');
          assert.match(await gap.locator('[data-projected="2"]').getAttribute('aria-label'), /hands-on work/);
          if (scale === 'small') {
            await gap.screenshot({ path: join(output, width + '-' + colorScheme + '-person-wait.png') });
          }
        }
        const boundaries = await cover.locator('.release-chart-scroll').evaluateAll(scrolls =>
          scrolls.map(scroll => {
            const bounds = scroll.parentElement.getBoundingClientRect();
            const boundary = scroll.querySelector('.release-chart-forecast-boundary').getBoundingClientRect();
            return { offset: boundary.left - bounds.left, width: bounds.width };
          }));
        assert.deepEqual(boundaries[0], boundaries[1]);
        for (const { offset, width } of boundaries) {
          assert.ok(Math.abs(offset - width / 3) <= 2, `Forecast line at ${offset}px in a ${width}px chart frame`);
        }
        if (scale === 'small') await page.screenshot({ path: join(output, width + '-' + colorScheme + '-chart.png') });
        const forecastScroll = gap.locator('.release-chart-scroll');
        const initialOffset = await forecastScroll.evaluate(scroll => scroll.scrollLeft);
        await forecastScroll.evaluate(scroll => { scroll.scrollLeft -= 44; });
        await scrollsSynced();
        assert.deepEqual(await scales(), initialScales);
        await forecastScroll.evaluate((scroll, position) => { scroll.scrollLeft = position; }, initialOffset);
        await scrollsSynced();
        const gapReadout = gap.locator('.chart-readout');
        const initialHeight = await gapReadout.evaluate(node => node.getBoundingClientRect().height);
        if (phone) await first.tap();
        else await first.hover();
        assert.equal(await gapReadout.locator('strong').textContent(), 'Projected');
        assert.match(await gapReadout.textContent(), /#203 File the summary/);
        const readout = await gapReadout.textContent();
        if (waits) {
          assert.match(readout, /about .* · waiting for the auditor's approval · projected gap 12 min/);
          assert.ok(!readout.includes('about ' + stamp + ' · '), 'the ETA advances from the version 5 snapshot');
          if (scale === 'small') await page.screenshot({ path: join(output, width + '-' + colorScheme + '-audit-wait.png') });
          if (phone) await gap.locator('.release-chart-quote').tap();
          else await first.press('Enter');
          const composer = page.locator(`#reply-${facts.root}-writing-body`);
          await composer.waitFor();
          assert.match(await composer.inputValue(),
            /^> Projected · #192 Review the field notes · #203 File the summary · waiting for the auditor's approval · projected gap 12 min\s*$/);
        } else {
          const time = chartMode === 'forecast-terminal' ? '11:12 AM' : stamp;
          assert.ok(readout.includes('about ' + time), 'the readout shows the full local clock');
        }
        assert.ok(await gapReadout.evaluate(node => node.getBoundingClientRect().height) === initialHeight);
        const leadFirst = lead.locator('[data-projected="0"]');
        await leadFirst.focus();
        await lead.locator('.chart-readout').filter({ hasText: 'Projected' }).waitFor();
        assert.ok(!requests.includes('releases') && !requests.includes('/interactive-html'), JSON.stringify(requests));
        assert.deepEqual(pageErrors, []);
        report.cases.push({ width, colorScheme, firstCardMs, requests, stamp, boundaries, initialOffset, fixedScales: initialScales });
        continue;
      }
      if (chartMode === 'audit') {
        const held = lead.locator('[data-release="154"]'), first = lead.locator('[data-release="155"]');
        assert.equal(await lead.locator('.release-chart-audit-caption').textContent(),
          'First pass: 6 of the last 10 releases · 14 of 40 shown');
        assert.equal(await held.locator('.release-chart-round-count').textContent(), '3');
        assert.equal(await held.locator('.release-chart-hatching').count(), 1);
        assert.equal(await first.locator('.release-chart-round-count').count(), 0);
        assert.equal(await first.locator('.release-chart-hatching').count(), 0);
        assert.equal(await gap.locator('.release-chart-round-count').count(), 0);
        assert.match(await held.getAttribute('aria-label'), /Audit: 3 rounds · #454/);
        assert.match(await first.getAttribute('aria-label'), /Audit: passed first time · #455/);
      } else if (chartMode === 'audit-partial') {
        const unknown = lead.locator('[data-release="154"]'), first = lead.locator('[data-release="155"]');
        assert.equal(await lead.locator('.release-chart-audit-caption').textContent(),
          'First pass: 1 of 2 recent releases');
        assert.equal(await lead.locator('[data-release="152"] .release-chart-round-count').textContent(), '4');
        assert.equal(await unknown.locator('.chart-mark.hollow').count(), 1);
        assert.equal(await unknown.locator('.release-chart-round-count').count(), 0);
        assert.equal(await first.locator('.chart-mark.hollow').count(), 0);
        assert.match(await unknown.getAttribute('aria-label'), /Audit: history unavailable · #454/);
        assert.match(await lead.locator('.release-chart-audit-legend').textContent(), /Outline: audit history unavailable/);
      }
      assert.equal(await gap.locator('[data-release="116"] .chart-value').textContent(), '88');
      assert.equal(await lead.locator('[data-release="116"] .chart-value').textContent(), '144');
      assert.equal(await lead.locator('[data-release="117"] .chart-mark').count(), 0);
      assert.equal(await cover.locator('iframe,script').count(), 0);
      const layout = () => cover.evaluate(wrapper => Array.from(wrapper.querySelectorAll('figure'), card => ({
        height: card.getBoundingClientRect().height,
        readoutHeight: card.querySelector('.chart-readout').getBoundingClientRect().height,
      })));
      const columns = () => cover.evaluate(wrapper => Array.from(wrapper.querySelectorAll('.release-chart-scroll'), scroll => {
        const left = release => scroll.querySelector(`[data-release="${release}"]`).getBoundingClientRect().left;
        const rect = scroll.getBoundingClientRect();
        return { offset: scroll.scrollLeft, oldest: left(116) - rect.left, newest: left(155) - rect.left, width: rect.width };
      }));
      const scrollTogether = async (card, offset) => {
        await card.locator('.release-chart-scroll').evaluate((scroll, x) => { scroll.scrollLeft = x; }, offset);
        await page.waitForFunction(x => Array.from(document.querySelectorAll('#messages .release-chart-scroll'))
          .every(scroll => scroll.scrollLeft === x), offset);
        const [gapColumn, leadColumn] = await columns();
        assert.equal(gapColumn.newest, leadColumn.newest);
      };
      const initialColumns = await columns();
      assert.deepEqual(initialColumns.map(column => column.offset), [0, 0]);
      for (const { oldest, newest, width } of initialColumns) {
        assert.ok(oldest + 44 < 0 && newest >= 0 && newest + 44 <= width);
      }
      if (scale === 'small') await page.screenshot({ path: join(output, width + '-' + colorScheme + '-chart.png') });
      await scrollTogether(gap, -160);
      assert.deepEqual(await scales(), initialScales);
      await scrollTogether(lead, 0);
      const blankLayout = await layout();
      const readout = gap.locator('.chart-readout');
      assert.equal(await readout.textContent(), '');
      const newest = gap.locator('[data-release="155"]');
      const newestLabel = await newest.getAttribute('aria-label');
      assert.match(newestLabel, /sharing the corrected copy with the volunteers/);
      if (phone) await newest.tap();
      else await newest.hover();
      await readout.filter({ hasText: newestLabel }).waitFor();
      assert.deepEqual(await layout(), blankLayout);
      if (!phone) {
        await page.mouse.move(0, 0);
        assert.equal(await readout.textContent(), '');
        assert.deepEqual(await layout(), blankLayout);
      }
      const stop = gap.locator('[data-release="116"]');
      const label = await stop.getAttribute('aria-label');
      assert.match(label, /Since previous release 88 min.*#416 Stage the field notes · #516 Read the archive/);
      if (phone) {
        await stop.tap();
        await readout.filter({ hasText: label }).waitFor();
      } else {
        await stop.hover();
        await readout.filter({ hasText: label }).waitFor();
        await page.mouse.move(0, 0);
        const next = gap.locator('[data-release="117"]');
        await stop.focus();
        await page.keyboard.press('Tab');
        assert.equal(await next.evaluate(node => node === document.activeElement), true);
        await readout.filter({ hasText: await next.getAttribute('aria-label') }).waitFor();
      }
      const leadStop = lead.locator('[data-release="116"]');
      if (phone) {
        await leadStop.tap();
        const touch = await leadStop.evaluate(node => ({
          highlight: getComputedStyle(node).getPropertyValue('-webkit-tap-highlight-color'),
          focused: node === document.activeElement,
          strokeWidth: getComputedStyle(node.querySelector('.release-chart-hit')).strokeWidth,
        }));
        assert.deepEqual(touch, { highlight: 'rgba(0, 0, 0, 0)', focused: true, strokeWidth: '2px' });
      } else await leadStop.hover();
      const leadReadout = lead.locator('.chart-readout').filter({ hasText: label });
      await leadReadout.waitFor();
      assert.equal(await leadReadout.textContent(), label);
      assert.deepEqual(await layout(), blankLayout);
      await scrollTogether(lead, 0);
      if (phone) await newest.tap();
      else await newest.hover();
      if (chartMode !== 'legacy') {
        const reviewed = lead.locator('[data-release="154"]');
        if (phone) await reviewed.tap();
        else await reviewed.hover();
        const audit = chartMode === 'audit' ? 'Audit: 3 rounds' : 'Audit: history unavailable';
        await lead.locator('.chart-readout').filter({ hasText: audit }).waitFor();
        assert.deepEqual(await layout(), blankLayout);
      }
      assert.ok(!requests.includes('releases') && !requests.includes('/interactive-html'), JSON.stringify(requests));
      assert.deepEqual(pageErrors, []);
      report.cases.push({ width, colorScheme, firstCardMs, requests, label, initialColumns, blankLayout, fixedScales: initialScales });
    } finally {
      await context.close();
    }
  }
} catch (error) {
  report.failure = error.stack;
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.cleanup = { browserClosed: !browser?.isConnected(), fixture: await exit, errors };
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
