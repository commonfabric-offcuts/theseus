import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const engine = process.env.AIM_ENGINE ?? 'chromium';
const output = process.argv[2];
const preview = process.argv.includes('--preview');
const expectMissing = process.argv.includes('--expect-missing');
const paging = process.argv.includes('--paging');
const gaps = process.argv.includes('--gaps');
const look = process.env.AIM_LOOK ?? 'black';
const colorScheme = process.env.AIM_COLOR_SCHEME ?? 'dark';
await mkdir(output, { recursive: true });
const fixtureArgs = ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-chart-fixture'];
if (gaps) fixtureArgs.push('--wiki-chart-gaps');
const fixture = spawn('/usr/bin/python3', fixtureArgs);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, look, colorScheme, pageErrors: [] };
const reads = [];
let browser;
try {
  const { origin } = await control({ method: 'ready' });
  const { page: wikiPage, offer } = await control({ method: 'wiki_chart_setup', paging });
  browser = engine === 'webkit' ? await webkit.launch() : await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const context = await browser.newContext({ viewport: { width: 1280, height: 920 }, colorScheme,
    timezoneId: 'America/Los_Angeles', locale: 'en-US' });
  await context.addInitScript(name => localStorage.setItem('theseus-look', name), look);
  const page = await context.newPage();
  page.on('request', request => {
    if (request.url().endsWith('/api/view')) reads.push(request.postDataJSON());
  });
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => report.pageErrors.push(error.message));
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  await page.getByRole('tab', { name: /^Knowledge/ }).click();
  await page.getByRole('button', { name: 'Solar pilot', exact: true }).click();
  const frame = page.locator('.wiki-page-frame');
  assert.ok(!reads.some(read => read.name === 'knowledge_page_view'));
  const openPage = frame.locator('.wiki-contents-name').getByText('Rooftop solar', { exact: true });
  await openPage.click();
  const chart = frame.locator('.wiki-chart');
  const plot = chart.locator('.wiki-chart-activate');
  const dots = chart.locator('.wiki-chart-dot');
  const tab = name => frame.getByRole('tab', { name, exact: true });
  const section = name => frame.getByRole('heading', { name, exact: true }).locator('xpath=../..');
  if (gaps) {
    const scenarios = [
      ['One month missing', '2026. Nothing recorded in May 2026', [2, 2]],
      ['Several months missing', '2026. Nothing recorded from April to July 2026', [2, 2]],
      ['Two stretches missing', '2026. Nothing recorded in 2 stretches', [3, 1, 1]],
      ['Daily records missing', '2026. Nothing recorded between May 2, 2026 and May 9, 2026', [2, 2]],
      ['Across New Year', '2025–2026. Nothing recorded from November 2025 to February 2026', [2, 2]],
      ['Within the usual range', '2026', [4]],
      ['Only three recorded dates', '2026', [4]],
      ['Isolated day in a dense chart', '2026. Nothing recorded in 2 stretches', [24, 1, 24]],
    ];
    report.gaps = [];
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 850 : 920 });
      for (const [name, subtitle, lengths] of scenarios) {
        await tab(name).click();
        await plot.waitFor();
        assert.equal(await chart.locator('.wiki-chart-subtitle').textContent(), 'Reading, ' + subtitle, name);
        const geometry = await chart.locator('.wiki-chart-plane').evaluate(plane => ({
          dots: Array.from(plane.querySelectorAll('.wiki-chart-dot'), dot => [parseFloat(dot.style.left), parseFloat(dot.style.top)]),
          lines: Array.from(plane.querySelectorAll('polyline'), line =>
            Array.from({ length: line.points.numberOfItems }, (_, index) => {
              const { x, y } = line.points.getItem(index);
              return [x, y];
            })),
        }));
        assert.equal(geometry.dots.length, lengths.reduce((sum, count) => sum + count, 0), name);
        let start = 0;
        const expectedLines = [];
        for (const length of lengths) {
          if (length > 1) expectedLines.push(geometry.dots.slice(start, start + length));
          else assert.equal(await dots.nth(start).isVisible(), true, name + ' keeps the isolated dot visible');
          start += length;
        }
        assert.deepEqual(geometry.lines.map(line => line.length), expectedLines.map(line => line.length), name);
        for (const [segment, line] of geometry.lines.entries()) {
          for (const [index, [x, y]] of line.entries()) {
            const [dotX, dotY] = expectedLines[segment][index];
            assert.ok(Math.abs(x - dotX) < .001 && Math.abs(y - dotY) < .001, name);
          }
        }
        assert.equal(await chart.locator('.wiki-chart-value:visible').count(), 2, name);
        assert.ok(await chart.locator('.wiki-chart-dates:visible span').count() > 0, name);
        if (name === 'Several months missing') await section(name).screenshot({
          path: join(output, 'gap-' + width + '.png'), animations: 'disabled',
        });
        await chart.getByRole('button', { name: 'See as a table' }).click();
        assert.equal(await chart.getByRole('row').count(), geometry.dots.length + 1, name);
        await chart.getByRole('button', { name: 'See as a chart' }).click();
        report.gaps.push({ name, width, subtitle, dots: geometry.dots.length, lines: geometry.lines.map(line => line.length) });
      }
    }
    assert.deepEqual(report.pageErrors, []);
  } else if (paging) {
    const title = 'From $200 in January 2025 to $154 in December 2026';
    const wholeRead = request => request.url().endsWith('/api/view') &&
      request.postDataJSON().name === 'knowledge_page_view' &&
      request.postDataJSON().args.section === 'Two years' && request.postDataJSON().args.limit === 100;
    const release = Promise.withResolvers();
    const delay = async route => {
      if (wholeRead(route.request())) await release.promise;
      await route.continue();
    };
    await page.route('**/api/view', delay);
    try {
      await Promise.all([page.waitForRequest(wholeRead), tab('Two years').click()]);
      assert.equal(await plot.count(), 0, 'the first twenty points must not look like the whole series');
    } finally {
      release.resolve();
    }
    await chart.getByRole('heading', { name: title }).waitFor();
    await page.unroute('**/api/view', delay);
    assert.equal(await dots.count(), 24);
    assert.equal(await frame.getByRole('button', { name: 'More rows', exact: true }).isVisible(), false);
    assert.ok(reads.some(read => read.name === 'knowledge_page_view' && read.args.section === 'Two years' && read.args.limit === 100));
    await section('Two years').screenshot({ path: join(output, 'whole-series.png'), animations: 'disabled' });
    const visibleDots = chart.locator('.wiki-chart-dot:visible');
    await page.setViewportSize({ width: 390, height: 850 });
    assert.equal(await visibleDots.count(), 24);
    await tab('Thirty months').click();
    await plot.waitFor();
    assert.equal(await dots.count(), 30);
    assert.equal(await visibleDots.count(), 2);
    await page.setViewportSize({ width: 1280, height: 920 });
    assert.equal(await visibleDots.count(), 30);

    await tab('Long run').click();
    await plot.waitFor();
    assert.equal(await dots.count(), 140);
    const line = chart.locator('polyline');
    assert.equal(await line.evaluate(el => el.points.numberOfItems), 140);
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 850 });
      assert.equal(await visibleDots.count(), 3, 'a dense series shows its ends and hollow offer');
      assert.equal(await chart.locator('.wiki-chart-dot[data-proposed]:visible').count(), 1);
      await section('Long run').screenshot({ path: join(output, 'long-run-' + width + '.png'), animations: 'disabled' });
    }
    await page.setViewportSize({ width: 390, height: 850 });
    await plot.press('ArrowLeft');
    assert.equal(await plot.evaluate(el => el === document.activeElement && el.matches(':focus-visible')), true);
    assert.equal(await plot.evaluate(el => getComputedStyle(el).outlineOffset), '-2px');
    assert.equal(await dots.nth(1).isVisible(), false);
    await plot.press('ArrowRight');
    assert.equal(await plot.getAttribute('data-fact-id'), 'k-fixture-long-run-1');
    assert.equal(await dots.nth(1).isVisible(), true);
    assert.equal(await visibleDots.count(), 4);

    const plane = chart.locator('.wiki-chart-plane');
    await plot.scrollIntoViewIfNeeded();
    const plotBox = await plane.boundingBox();
    const center = await dots.nth(63).evaluate(dot => {
      const box = dot.getBoundingClientRect();
      return box.x + box.width / 2;
    });
    const bottom = plotBox.y + plotBox.height - 5;
    await page.mouse.move(center, bottom);
    assert.equal(await plot.getAttribute('data-fact-id'), 'k-fixture-long-run-63');
    assert.equal(await dots.nth(63).isVisible(), true);
    assert.equal(await dots.nth(1).isVisible(), false);
    await page.mouse.click(center, bottom);
    const longRunCard = frame.getByRole('dialog', { name: 'Fact card' });
    await longRunCard.getByText('Long run reading 64', { exact: true }).waitFor();
    await longRunCard.getByRole('button', { name: 'Close', exact: true }).click();
    await chart.getByRole('button', { name: 'See as a table' }).click();
    assert.equal(await chart.getByRole('row').count(), 141);
    report.crowded = { points: 140, restingMarkers: 3, selectedByPointer: 64, selectedByKeyboard: 2 };
    await page.setViewportSize({ width: 1280, height: 920 });

    await tab('Sensor log').click();
    await plot.waitFor();
    assert.equal(await dots.count(), 500);
    assert.equal(await frame.getByRole('button', { name: 'More rows', exact: true }).isVisible(), false);
    await control({ method: 'wiki_chart_sensor_add', page: wikiPage });
    await chart.getByRole('table').waitFor();
    assert.equal(await chart.getByRole('row').count(), 101);
    assert.equal(await plot.count(), 0);
    assert.equal(await chart.getByRole('heading').count(), 0);
    for (const count of [201, 301, 401, 501, 502]) {
      await frame.getByRole('button', { name: 'More rows', exact: true }).click();
      await page.waitForFunction(rows => document.querySelector('.wiki-chart-table')?.rows.length === rows, count);
      assert.equal(await plot.count(), 0);
    }
    const pagedReads = reads.filter(read => read.name === 'knowledge_page_view' && read.args.section === 'Sensor log');
    assert.ok(pagedReads.filter(read => read.args.cursor).every(read => read.args.limit === 100));
    await frame.getByRole('button', { name: '‹ Wikis' }).click();
    await page.getByRole('button', { name: 'Solar research Learns', exact: true }).click();
    const home = page.locator('.research-home-section[data-section="Two years"]');
    await home.getByRole('heading', { name: title }).waitFor();
    assert.equal(await home.locator('.wiki-chart-dot').count(), 24);
    assert.equal(await home.getByRole('button', { name: 'More rows', exact: true }).isVisible(), false);
    assert.deepEqual(report.pageErrors, []);
    report.wholeSeries = { page: 24, home: 24, plotted: 500, table: 501 };
  } else if (expectMissing) {
    await tab('Bill change').click();
    await frame.getByText('Bill change 2026-03-12', { exact: true }).waitFor();
    assert.equal(await plot.count(), 0);
    assert.ok(reads.some(read => read.name === 'knowledge_page_view' && read.args.section === 'Bill change'));
    report.baseUsesFacts = true;
  } else {
    await tab('Bill change').click();
    await plot.waitFor();
    const geometry = await dots.evaluateAll(nodes => nodes.map(dot => [parseFloat(dot.style.left), parseFloat(dot.style.top)]));
    assert.equal(geometry.length, 3);
    assert.ok(geometry[1][0] < 20, 'March is much closer to February than to September');
    const zero = Number(await chart.locator('.wiki-chart-zero').getAttribute('y1'));
    assert.ok(geometry[0][1] < zero && geometry[1][1] > zero && geometry[2][1] > geometry[1][1]);
    const wantMonths = ['2026-02-15', '2026-04-16', '2026-06-16', '2026-08-16'];
    const checkCalendar = async () => {
      const marks = chart.locator('.wiki-chart-dates:visible > span');
      const dateline = await marks.evaluateAll(nodes => nodes.map(node => [node.dataset.date, parseFloat(node.style.left)]));
      assert.deepEqual(dateline.map(([date]) => date.slice(0, 10)), wantMonths);
      const first = Date.parse('2026-02-01'), end = Date.parse('2026-10-01') - 1;
      for (const [date, position] of dateline) assert.ok(Math.abs(position - 100 * (Date.parse(date) - first) / (end - first)) < .001);
      assert.match(await marks.first().textContent(), /Feb 2026/);
    };
    await checkCalendar();
    report.negative = { geometry, zero, calendar: wantMonths };
    await section('Bill change').screenshot({ path: join(output, 'negative-' + look + '-1280.png'), animations: 'disabled' });
    await page.setViewportSize({ width: 390, height: 850 });
    await checkCalendar();
    await section('Bill change').screenshot({ path: join(output, 'negative-' + look + '-390.png'), animations: 'disabled' });
    assert.deepEqual(report.pageErrors, []);
    await page.setViewportSize({ width: 1280, height: 920 });
    await tab('Power bill').click();
    await chart.getByRole('heading', { name: 'From $212 in January 2026 to $83 in September 2026' }).waitFor();
    assert.equal(await dots.count(), 9);
    const hollow = chart.locator('.wiki-chart-dot[data-proposed]');
    assert.equal(await hollow.count(), 1);
    await chart.getByText('Worked out from other facts').waitFor();
    assert.deepEqual(await chart.locator('.wiki-chart-dates:visible > span').allTextContents(), ['Jan 2026', 'Mar', 'May', 'Jul', 'Sep']);
    const billPositions = await dots.evaluateAll(nodes => nodes.map(dot => parseFloat(dot.style.left)));
    const firstLeft = await chart.locator('.wiki-chart-value').first().evaluate(label => {
      const dot = label.closest('.wiki-chart-plane').querySelector('.wiki-chart-dot').getBoundingClientRect();
      return label.getBoundingClientRect().left - (dot.left + dot.width / 2);
    });
    assert.ok(Math.abs(firstLeft) < 1, 'the first value starts at its dot');
    assert.ok(billPositions[0] > 10 && billPositions.at(-1) < 100,
      'the January 31 and September 30 dots sit inside their calendar months');
    const toggle = chart.getByRole('button', { name: 'See as a table' });
    assert.equal(await toggle.evaluate(el => getComputedStyle(el).textDecorationStyle), 'dotted');
    await section('Power bill').screenshot({ path: join(output, 'nine-' + look + '-1280.png'), animations: 'disabled' });
    await page.setViewportSize({ width: 390, height: 850 });
    await section('Power bill').screenshot({ path: join(output, 'nine-' + look + '-390.png'), animations: 'disabled' });
    await page.setViewportSize({ width: 1280, height: 920 });
    if (!preview) {
      await page.setViewportSize({ width: 390, height: 850 });
      await tab('Two bills').click();
      await chart.getByRole('table').waitFor();
      assert.equal(await chart.getByRole('row').count(), 3);
      assert.equal(await plot.count(), 0);
      const row = chart.getByRole('row').nth(1);
      const sourceLink = row.getByRole('link', { name: 'Bill for 2026-01-01' });
      assert.equal(await sourceLink.evaluate(el => getComputedStyle(el).textDecorationStyle), 'dotted');
      const aligned = await row.evaluate(el => [...el.querySelectorAll('time, .wiki-chart-action')].map(words => {
        const range = document.createRange();
        range.selectNodeContents(words);
        return range.getBoundingClientRect().top;
      }));
      assert.ok(Math.abs(aligned[0] - aligned[1]) < 2, `date and amount alignment: ${aligned}`);
      await section('Two bills').screenshot({ path: join(output, 'table-390.png'), animations: 'disabled' });
      await page.setViewportSize({ width: 1280, height: 920 });
      await tab('Power bill').click();
      await toggle.waitFor();

      await chart.getByRole('button', { name: 'See as a table' }).click();
      assert.equal(await chart.getByRole('row').count(), 10);
      assert.equal(await chart.getByRole('link', { name: 'Bill for 2026-01-31' }).getAttribute('href'),
        'https://example.com/bills/monthly-1');
      await chart.getByRole('button', { name: 'See as a chart' }).click();
      await plot.focus();
      for (let i = 0; i < 4; i++) await plot.press('ArrowRight');
      assert.match(await chart.locator('.wiki-chart-point').textContent(), /May 31, 2026 · \$121 · Worked out/);
      const proposedID = await plot.getAttribute('data-fact-id');
      assert.equal(proposedID, offer.fact_id);
      await plot.press('Enter');
      const proposal = frame.locator(`.wiki-proposal-row[data-proposal-id="${proposedID}"]`);
      await proposal.waitFor();
      assert.equal(await proposal.evaluate(row => row === document.activeElement), true);
      await proposal.getByRole('checkbox').check();
      await frame.getByRole('button', { name: 'Record selected', exact: true }).click();
      await proposal.waitFor({ state: 'detached' });
      await openPage.click();
      await tab('Power bill').click();
      await plot.waitFor();
      assert.equal(await dots.count(), 9);
      assert.equal(await hollow.count(), 0);
      assert.equal(await chart.getByText('Worked out from other facts').count(), 0);
      await chart.getByRole('button', { name: 'See as a table' }).click();
      assert.equal(await chart.getByRole('button', { name: '$121', exact: true }).getAttribute('data-fact-id'), proposedID);
      await chart.getByRole('button', { name: 'See as a chart' }).click();
      report.recordedOffer = proposedID;

      await plot.scrollIntoViewIfNeeded();
      const rect = await chart.locator('.wiki-chart-plane').boundingBox();
      await page.mouse.move(rect.x, rect.y + rect.height - 5);
      await page.mouse.down();
      try {
        const refreshed = page.waitForResponse(response => {
          if (!response.url().endsWith('/api/view')) return false;
          const { name, args } = response.request().postDataJSON();
          return name === 'knowledge_page_view' && args.section === 'Power bill';
        });
        await control({ method: 'wiki_chart_add', page: wikiPage });
        await (await refreshed).finished();
        assert.equal(await dots.count(), 9, 'the held point remains in the old chart through the refresh');
      } finally {
        await page.mouse.up();
      }
      await frame.locator('.wiki-fact-card-host .knowledge-card').getByText('Power bill 2026-01-31', { exact: true }).waitFor();
      await page.waitForFunction(() => document.querySelectorAll('.wiki-chart-dot').length === 10);
      report.heldPress = true;
      const card = frame.getByRole('dialog', { name: 'Fact card' });
      await card.getByRole('button', { name: 'Close', exact: true }).click();

      await tab('Mixed bills').click();
      await chart.getByText("One value isn't in $: Bill for May.", { exact: false }).waitFor();
      assert.equal(await plot.count(), 0);
      assert.equal(await chart.getByRole('table').count(), 0);
      await chart.getByRole('button', { name: 'Open it' }).click();
      await card.getByText('Bill for May', { exact: true }).waitFor();
      await card.getByRole('button', { name: 'Close', exact: true }).click();
      await tab('Plain readings').click();
      await chart.getByText("One value isn't a plain number: Plain readings 2026-05-31.", { exact: false }).waitFor();

      const phone = await browser.newContext({ viewport: { width: 390, height: 850 }, colorScheme, hasTouch: true });
      try {
        await phone.addInitScript(name => localStorage.setItem('theseus-look', name), look);
        const touch = await phone.newPage();
        touch.setDefaultTimeout(12000);
        await touch.goto(origin + '/?topic=t1');
        await touch.locator('body[data-ready=true]').waitFor();
        await touch.getByRole('tab', { name: /^Knowledge/ }).click();
        await touch.getByRole('button', { name: 'Solar pilot', exact: true }).click();
        await touch.locator('.wiki-contents-name').getByText('Rooftop solar', { exact: true }).tap();
        await touch.getByRole('tab', { name: 'Bill change', exact: true }).tap();
        const touchPlot = touch.locator('.wiki-chart-plane');
        await touchPlot.scrollIntoViewIfNeeded();
        const box = await touchPlot.boundingBox();
        const middle = await touchPlot.locator('.wiki-chart-dot').nth(1).boundingBox();
        await touch.touchscreen.tap(middle.x + middle.width / 2, box.y + 5);
        await touch.getByRole('dialog', { name: 'Fact card' })
          .getByText('Bill change 2026-03-12', { exact: true }).waitFor();
        report.touch = true;
      } finally {
        await phone.close();
      }
    }
    await tab('Large bills').click();
    await plot.waitFor();
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 850 });
      const labels = await chart.locator('.wiki-chart-value').evaluateAll(nodes => nodes.map(el => ({
        within: el.scrollWidth <= el.clientWidth,
        left: el.getBoundingClientRect().left, right: el.getBoundingClientRect().right,
      })));
      assert.ok(labels.every(label => label.within && label.left >= 0 && label.right <= width));
      await section('Large bills').screenshot({ path: join(output, 'large-' + look + '-' + width + '.png'), animations: 'disabled' });
    }
    report.longLabels = true;
    if (!preview) {
      await tab('Daily bills').click();
      await plot.waitFor();
      const labels = await chart.locator('.wiki-chart-dates:visible > span').evaluateAll(marks => marks.map(mark => {
        const box = mark.getBoundingClientRect();
        return { text: mark.textContent, left: box.left, right: box.right };
      }));
      assert.deepEqual(labels.map(label => label.text), ['Nov 28, 2026', 'Jan 9, 2027']);
      assert.ok(labels[0].right < labels[1].left);
      await section('Daily bills').screenshot({ path: join(output, 'days-320.png'), animations: 'disabled' });
      await tab('Yearly bills').click();
      await plot.waitFor();
      assert.deepEqual(await chart.locator('.wiki-chart-dates:visible > span').allTextContents(), ['2022', '2024', '2026']);
      const endpoints = await dots.evaluateAll(nodes => nodes.map(node => parseFloat(node.style.left)));
      assert.ok(endpoints[0] > 19 && endpoints.at(-1) < 100);
    }
    report.contrast = await chart.evaluate(el => {
      const style = getComputedStyle(el);
      function rgb(color) {
        if (color.startsWith('#')) return color.slice(1).match(/../g).map(hex => parseInt(hex, 16));
        return color.match(/[\d.]+/g).slice(0, 3).map(Number);
      }
      function luminance(color) {
        const channels = rgb(color).map(value => {
          const c = value / 255;
          return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
        });
        return .2126 * channels[0] + .7152 * channels[1] + .0722 * channels[2];
      }
      const paper = luminance(style.getPropertyValue('--knowledge-paper').trim());
      function against(color) {
        const light = luminance(color);
        return (Math.max(light, paper) + .05) / (Math.min(light, paper) + .05);
      }
      return {
        ink: against(getComputedStyle(el.querySelector('.wiki-chart-value')).color),
        muted: against(getComputedStyle(el.querySelector('.wiki-chart-subtitle')).color),
        line: against(getComputedStyle(el.querySelector('polyline')).stroke),
        dot: against(getComputedStyle(el.querySelector('.wiki-chart-dot')).borderTopColor),
      };
    });
    assert.ok(report.contrast.ink >= 4.5 && report.contrast.muted >= 4.5);
    assert.ok(report.contrast.line >= 3 && report.contrast.dot >= 3);
    assert.deepEqual(report.pageErrors, []);
  }
} finally {
  await writeFile(join(output, 'report.json'), JSON.stringify({ ...report, fixtureErrors: errors(), reads: reads.filter(read => read.name?.startsWith('knowledge_')).slice(-25) }, null, 2) + '\n');
  await browser?.close();
  fixture.kill();
  await exit;
}
