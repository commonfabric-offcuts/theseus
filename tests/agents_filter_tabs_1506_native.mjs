import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, mode] = process.argv.slice(2);
const baseline = mode === 'baseline';
const engines = await import(process.env.AIM_PLAYWRIGHT_CORE);
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py', '--topic-pill-menu']);
const fixture = fixtureControl(child);
const report = { head, baseline, cases: [] };
const failures = [];
const emptyWords = ['No team members to show.', 'No hosted agents on this team.',
  "No agents on Tony's Mac on this team.", 'No retired agents on this team.'];
await mkdir(output, { recursive: true });

async function checkTabs(page, origin, sample, { empty }) {
  const { label, look, width } = sample;
  const panel = page.locator('#team-page');
  const bar = panel.locator('.team-filters');
  const buttons = bar.locator('.team-filter');
  const readNames = [], errors = [];
  let team;
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/view', async route => {
    const packet = route.request().postDataJSON();
    readNames.push(packet.name);
    if (packet.name !== 'workspace_team') return route.continue();
    const response = await route.fetch();
    team = await response.json();
    if (empty) team.items = [];
    return route.fulfill({ response, json: team });
  });
  await page.goto(origin + '/?team=w1');
  await bar.waitFor();
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await page.locator('html').getAttribute('data-look'), look);
  assert.equal(await buttons.count(), 4);
  assert.equal(readNames.includes('workspace_retired'), false);
  const expectedCounts = [team.items.filter(row => !row.retired).length,
    ...['hosted', 'mac'].map(kind => team.items.filter(row => !row.retired && row.kind === kind).length)];
  const seats = bar.locator('.team-seat-count');
  assert.match(await seats.textContent(), /\d+ of 25 hosted seats in use/);
  const tab = index => buttons.nth(index);
  const selected = async index => {
    const attr = baseline ? 'aria-pressed' : 'aria-selected';
    assert.equal(await bar.locator(`[${attr}=true]`).count(), 1);
    assert.equal(await tab(index).getAttribute(attr), 'true');
  };
  const press = index => width === 390 ? tab(index).tap() : tab(index).click();
  const capture = name => bar.screenshot({ path: join(output, `${label}-${name}.png`) });
  await selected(0);
  if (empty) {
    for (let index = 0; index < emptyWords.length; index++) {
      if (index > 0) await press(index);
      await panel.locator('.team-note').filter({ hasText: emptyWords[index] }).waitFor();
      if (!baseline) {
        const badge = tab(index).locator('.topic-knowledge-count');
        assert.equal(await badge.textContent(), '0');
        assert.equal(await badge.isVisible(), true);
      }
      await selected(index);
    }
    if (!baseline) await panel.getByRole('tabpanel', { name: 'Retired 0' }).waitFor();
    assert.equal(readNames.filter(name => name === 'workspace_retired').length, 1);
    assert.deepEqual(errors, []);
    return { label, emptyWords };
  }

  await capture('everyone');
  if (baseline) {
    await press(1);
    await selected(1);
    await capture('hosted');
    return { label, legacyPills: true };
  }
  assert.equal(await bar.getByRole('tablist', { name: 'Filter Team' }).count(), 1);
  assert.equal(await bar.getByRole('tab', { name: `Everyone ${expectedCounts[0]}` }).count(), 1);
  assert.equal(await bar.getByRole('tab', { name: 'Retired', exact: true }).count(), 1);
  const grid = panel.getByRole('tabpanel');
  assert.equal(await grid.count(), 1);
  assert.deepEqual(await buttons.locator('.topic-knowledge-count:visible').allTextContents(), expectedCounts.map(String));
  const layout = await bar.evaluate(node => {
    const strip = node.querySelector('.team-filter-tabs');
    const tabs = [...strip.children];
    const first = tabs[0], seats = node.querySelector('.team-seat-count');
    const topTab = document.querySelector('.topic-header-tabs [role=tab]');
    const style = getComputedStyle(first), topStyle = getComputedStyle(topTab);
    const active = getComputedStyle(first, '::after');
    const stripStyle = getComputedStyle(strip), rowStyle = getComputedStyle(strip.parentElement);
    return {
      height: tabs.map(tab => tab.getBoundingClientRect().height),
      tops: tabs.map(tab => Math.round(tab.getBoundingClientRect().top)),
      tabFont: [style.fontWeight, style.fontSize],
      headerFont: [topStyle.fontWeight, topStyle.fontSize],
      fill: style.backgroundColor,
      activeColor: style.color,
      inactiveColor: getComputedStyle(tabs[1]).color,
      underlineColor: active.backgroundColor,
      underlineHeight: active.height,
      gap: stripStyle.gap,
      hairlines: [stripStyle.borderBottomWidth, rowStyle.borderBottomWidth, getComputedStyle(seats).borderTopWidth],
      phone: seats.getBoundingClientRect().top >= first.getBoundingClientRect().bottom,
      seatFont: getComputedStyle(seats).fontSize,
      overflow: document.documentElement.scrollWidth > innerWidth + 1,
      labels: tabs.map(tab => tab.textContent.trim()),
    };
  });
  const headerColors = await page.locator('.topic-header-tabs').evaluate(strip => ({
    muted: getComputedStyle(strip.querySelector('[aria-selected=false]')).color,
    ink: getComputedStyle(strip.querySelector('[aria-selected=true]')).color,
    accent: getComputedStyle(strip.querySelector('[aria-selected=true]'), '::after').backgroundColor,
  }));
  assert.deepEqual(layout.tabFont, layout.headerFont);
  assert.equal(layout.fill, 'rgba(0, 0, 0, 0)');
  assert.equal(layout.activeColor, headerColors.ink);
  assert.equal(layout.inactiveColor, headerColors.muted);
  assert.equal(layout.underlineColor, headerColors.accent);
  assert.equal(layout.underlineHeight, '2px');
  assert.deepEqual(layout.hairlines.sort(), ['0px', '0px', '1px']);
  assert.equal(layout.gap, layout.phone ? '14px' : '24px');
  assert.equal(layout.phone, width === 390);
  assert.equal(layout.seatFont, '12px');
  assert.ok(layout.height.every(height => height >= 44));
  assert.equal(new Set(layout.tops).size, 1);
  assert.equal(layout.overflow, false);

  await tab(0).focus();
  const checkFocusRing = index => tab(index).evaluate(node => {
    const style = getComputedStyle(node);
    const halo = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
    const tab = node.getBoundingClientRect();
    const strip = node.parentElement.getBoundingClientRect();
    const count = node.querySelector('.topic-knowledge-count').getBoundingClientRect();
    return { offset: parseFloat(style.outlineOffset), width: parseFloat(style.outlineWidth),
      fits: tab.left - halo >= strip.left - 1 && tab.right + halo <= strip.right + 1 &&
        tab.top - halo >= strip.top - 1 && tab.bottom + halo <= strip.bottom + 1,
      containsCount: count.width > 0 && count.left >= tab.left && count.right <= tab.right,
      underlineHeight: getComputedStyle(node, '::after').height };
  });
  const assertFocusRing = async index => {
    const ring = await checkFocusRing(index);
    assert.ok(ring.offset >= 2 && ring.width >= 2 && ring.fits && ring.containsCount, JSON.stringify(ring));
    assert.equal(ring.underlineHeight, '2px');
  };
  const key = async (words, index) => {
    await page.keyboard.press(words);
    await selected(index);
    assert.equal(await tab(index).evaluate(node => node === document.activeElement), true);
    assert.equal(await grid.getAttribute('aria-labelledby'), await tab(index).getAttribute('id'));
    assert.deepEqual(await buttons.evaluateAll(tabs => tabs.map(tab => tab.tabIndex)),
      [0, 1, 2, 3].map(at => at === index ? 0 : -1));
  };
  await key('ArrowRight', 1);
  await assertFocusRing(1);
  await capture('hosted');
  await key('ArrowRight', 2);
  await key('ArrowRight', 3);
  await panel.locator('.team-note').filter({ hasText: emptyWords[3] }).waitFor();
  assert.equal(await tab(3).locator('.topic-knowledge-count').textContent(), '0');
  await key('ArrowRight', 0);
  await key('ArrowLeft', 3);
  await key('Home', 0);
  assert.equal(readNames.filter(name => name === 'workspace_retired').length, 1);

  // Use a narrower embedded panel to exercise overflow even when the four
  // English labels fit the standard 390px viewport on this machine.
  await bar.evaluate(node => { node.style.maxInlineSize = '255px'; });
  const strip = bar.getByRole('tablist');
  assert.ok(await strip.evaluate(node => node.scrollWidth > node.clientWidth));
  const y = await page.evaluate(() => scrollY);
  await key('End', 3);
  await assertFocusRing(3);
  const scrolled = await strip.evaluate(node => {
    const bounds = node.getBoundingClientRect();
    const tab = node.querySelector('[aria-selected=true]').getBoundingClientRect();
    return { x: node.scrollLeft, visible: tab.left >= bounds.left - 1 && tab.right <= bounds.right + 1 };
  });
  assert.ok(scrolled.x > 0 && scrolled.visible);
  assert.ok(Math.abs(await page.evaluate(() => scrollY) - y) < 2, 'selection scrolls the row horizontally only');
  await key('Home', 0);
  await assertFocusRing(0);
  assert.equal(Math.round(await strip.evaluate(node => node.scrollLeft)), 0);
  await tab(3).focus();
  await page.keyboard.press('Enter');
  await selected(3);
  assert.equal(new URL(page.url()).searchParams.get('view'), 'agents');
  assert.deepEqual(errors, []);
  return { label, expectedCounts, layout, scrolled };
}

try {
  const { origin } = await fixture.control({ method: 'ready' });
  for (const name of ['chromium', 'webkit']) {
    const samples = [1280, 390].flatMap(width => ['black', 'paper'].flatMap(look =>
      ['light', 'dark'].map(scheme => ({ width, look, scheme, label: `${name}-${width}-${look}-${scheme}` }))))
      .filter(sample => sample.label.includes(process.env.AIM_FILTER_CASE ?? ''));
    if (!samples.length) continue;
    const browser = await engines[name].launch(name === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    try {
      for (const sample of samples) {
        const study = { ...sample, engine: name, version: browser.version() };
        report.cases.push(study);
        try {
          for (const empty of [false, true]) {
            const context = await browser.newContext({ viewport: { width: sample.width, height: 900 },
              locale: 'en-US', colorScheme: sample.scheme, hasTouch: sample.width === 390, reducedMotion: 'reduce' });
            try {
              await context.addInitScript(look => localStorage.setItem('theseus-look', look), sample.look);
              const page = await context.newPage();
              page.setDefaultTimeout(12000);
              study[empty ? 'empties' : 'standard'] = await checkTabs(page, origin, sample, { empty });
            } finally { await context.close(); }
          }
          console.log(sample.label, 'passed');
        } catch (error) {
          study.error = error.stack;
          failures.push(error);
          console.error(sample.label, error.message);
        }
      }
    } finally { await browser.close(); }
  }
} finally {
  child.stdin.end();
  assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
if (failures.length) throw new AggregateError(failures, 'Agents filter tab cases failed');
