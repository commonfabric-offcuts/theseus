import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output] = process.argv.slice(2);
assert.ok(output, 'provide an evidence directory');
await mkdir(output, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
const fixture = fixtureControl(child);
const results = [];
const widths = [1000, 1280, 1440, 1900];

async function measure(page, count) {
  const bar = page.locator('.topic-header-bar:not([data-phone])');
  await page.waitForFunction(count => {
    const bar = document.querySelector('.topic-header-bar:not([data-phone])');
    const visible = bar?.querySelectorAll('.chips > .person-pill').length;
    const hidden = bar?.querySelectorAll('.topic-header-folded-pills > .person-pill').length;
    return visible + hidden === count;
  }, count);
  return bar.evaluate(async bar => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const tabs = bar.querySelector('.topic-header-tabs').getBoundingClientRect();
    const tray = bar.querySelector('.topic-header-roster').getBoundingClientRect();
    const chips = bar.querySelector('#participants > .chips');
    const row = [...chips.children];
    const summary = chips.querySelector('.topic-header-more');
    const folded = bar.querySelector('.topic-header-folded-pills');
    const pillNames = nodes => [...nodes].map(pill => pill.querySelector('.pill-name')?.textContent.trim());
    return {
      width: innerWidth, type: document.documentElement.dataset.type ?? 'system',
      visible: pillNames(chips.querySelectorAll(':scope > .person-pill')),
      folded: pillNames(folded?.children ?? []),
      more: summary ? Number(summary.textContent.match(/\+(\d+)/)?.[1]) : 0,
      addLast: row.at(-1)?.matches('.add-chip'),
      tabsRight: tabs.right,
      trayLeft: tray.left,
      firstLeft: row[0]?.getBoundingClientRect().left,
      count: row.length,
      lastMargins: row.map(node => getComputedStyle(node).marginInlineStart),
      gap: getComputedStyle(chips).columnGap,
      pageWidth: document.documentElement.scrollWidth,
    };
  });
}

try {
  const { origin } = await fixture.control({ method: 'ready' });
  await fixture.control({ method: 'topic-add-crowds', counts: [8, 12] });
  for (const count of [8, 12]) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, reducedMotion: 'reduce' });
    try {
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(origin + '/?topic=add-crowd-' + count);
      await page.locator('body[data-ready=true]').waitFor();
      for (const type of ['System', 'Editorial']) {
        await page.getByRole('button', { name: type, exact: true }).click();
        for (const width of widths) {
          await page.setViewportSize({ width, height: 860 });
          const result = await measure(page, count);
          assert.equal(result.type, type.toLowerCase());
          results.push({ people: count, ...result });
          await page.screenshot({ path: join(output, `${count}-${type.toLowerCase()}-${width}.png`) });
        }
      }
      const more = page.locator('.topic-header-bar .topic-header-more');
      const label = await more.getAttribute('aria-label');
      await more.click();
      const overflow = page.getByRole('dialog', { name: /^\d+ more in this topic$/ });
      await overflow.waitFor();
      assert.equal(await overflow.locator('.person-pill').count(), Number(label.match(/^\d+/)[0]));
      await page.keyboard.press('Escape');
      await overflow.waitFor({ state: 'hidden' });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator('.topic-header-bar[data-phone]').waitFor();
      await page.locator('.topic-header .topic-header-roster').waitFor();
      await page.getByRole('tab', { name: 'Agents', exact: true }).waitFor();
      await page.getByRole('tab', { name: 'Feed', exact: true }).waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  }
} finally {
  await writeFile(join(output, 'metrics.json'), JSON.stringify(results, null, 2) + '\n');
  await browser.close();
  child.stdin.end();
  assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
}

assert.equal(results.length, 4 * widths.length);
for (const result of results) {
  const { visible, folded, more, people, width, type, firstLeft, tabsRight } = result;
  const label = `${people} people at ${width}px in ${type}`;
  assert.ok(firstLeft - tabsRight >= 16, `${label}: first control is ${firstLeft - tabsRight}px past Agents`);
  assert.equal(visible.length + more, people, label);
  assert.equal(more, folded.length, label);
  assert.equal(new Set([...visible, ...folded]).size, people, label);
  assert.equal([...visible, ...folded].at(-1), 'Tony', label);
  assert.equal(result.addLast, true, label);
  assert.ok(result.lastMargins.every(margin => margin === '0px'), label);
  assert.equal(result.pageWidth, width, label);
}
console.log('PASS desktop tabs, pill gap, complete roster, overflow, add control and phone layout');
