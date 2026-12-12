import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, mode] = process.argv.slice(2);
assert.ok(output, 'provide an evidence directory');
await mkdir(output, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
const fixture = fixtureControl(child);
const results = [];
const widths = [1000, 1280, 1440, 1900];

async function capture(page, count, path) {
  const bar = page.locator('.topic-header-bar:not([data-phone])');
  await page.waitForFunction(count => {
    const bar = document.querySelector('.topic-header-bar:not([data-phone])');
    const visible = bar?.querySelectorAll('.chips > .person-pill').length;
    const hidden = bar?.querySelectorAll('.topic-header-folded-pills > .person-pill').length;
    return visible + hidden === count;
  }, count);
  await bar.evaluate(async bar => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const label = bar.querySelector('.topic-header-tabs > :last-child > span');
    const tabs = bar.querySelector('.topic-header-tabs');
    const tray = bar.querySelector('.topic-header-roster');
    const chips = bar.querySelector('#participants > .chips');
    const firstPill = chips.querySelector(':scope > .person-pill');
    const frames = [];
    let frame;
    const record = () => {
      frames.push({
        labelRight: label.getBoundingClientRect().right,
        tabsRight: tabs.getBoundingClientRect().right,
        trayLeft: tray.getBoundingClientRect().left,
        pillLeft: firstPill.getBoundingClientRect().left,
      });
      frame = requestAnimationFrame(record);
    };
    record();
    window.finishTopicHeaderCapture = () => {
      record();
      cancelAnimationFrame(frame);
      delete window.finishTopicHeaderCapture;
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
        frames,
        lastMargins: row.map(node => getComputedStyle(node).marginInlineStart),
        pageWidth: document.documentElement.scrollWidth,
      };
    };
  });
  await page.screenshot({ path });
  return page.evaluate(() => window.finishTopicHeaderCapture());
}

async function motion(origin) {
  const topic = 'add-crowd-8';
  const promoted = 'roster-helper-04';
  const page = await browser.newPage({ viewport: { width: 1900, height: 860 }, reducedMotion: 'no-preference' });
  try {
    await page.goto(origin + '/?topic=' + topic);
    await page.locator('body[data-ready=true]').waitFor();
    const bar = page.locator('.topic-header-bar:not([data-phone])');
    await bar.locator(`.topic-header-folded-pills [data-topic-agent="${promoted}"]`).waitFor({ state: 'attached' });
    // Keep the leading edge tight as the live Ask changes the waiting action and pill widths.
    await page.addStyleTag({ content: '.topic-header-bar .topic-header-actions { display: none !important; } '
      + '.topic-header-bar .topic-header-roster .participants > .chips { justify-content: flex-start; box-sizing: border-box; padding-inline-start: 8px; }' });
    await bar.evaluate(async (bar, promoted) => {
      await document.fonts.ready;
      const tabs = bar.querySelector('.topic-header-tabs');
      const row = bar.querySelector('#participants > .chips');
      const frames = [];
      const sample = () => {
        const first = row.querySelector('.person-pill');
        if (first?.querySelector('[data-topic-agent]')?.dataset.topicAgent === promoted) {
          const slide = first.getAnimations().find(animation => animation.effect.getTiming().duration === 220 && !animation.animationName);
          frames.push({ gap: first.getBoundingClientRect().left - tabs.getBoundingClientRect().right,
            highlight: first.classList.contains('pill-arrive'), time: slide?.currentTime ?? null });
          if (frames.some(frame => frame.time !== null) && !slide) {
            window.topicHeaderArrivalFrames = frames;
            return;
          }
        }
        requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    }, promoted);
    await fixture.control({ method: 'desktop-header-ask', topic, actor: promoted, words: 'May I update the workshop plan?' });
    await page.waitForFunction(() => window.topicHeaderArrivalFrames?.length > 0);
    const frames = await page.evaluate(() => window.topicHeaderArrivalFrames);
    const during = frames.filter(frame => frame.time !== null && frame.time > 0);
    await writeFile(join(output, 'arrival-motion.json'), JSON.stringify(frames, null, 2) + '\n');
    assert.ok(during.length >= 3, 'sampled visible frames of the live pill slide');
    assert.ok(during.some(frame => frame.highlight), 'the promoted pill keeps its arrival highlight');
    const smallest = Math.min(...during.map(frame => frame.gap));
    assert.ok(smallest >= 16, `during normal motion the promoted pill was ${smallest}px past Agents`);
    assert.ok(Math.max(...during.map(frame => frame.gap)) > smallest + 0.5,
      'the promoted pill still slides when there is room');
    console.log(`PASS ${during.length} live arrival frames at least 16 px after Agents with normal motion`);
  } finally {
    await page.close();
  }
}

try {
  const { origin } = await fixture.control({ method: 'ready' });
  await fixture.control({ method: 'topic-add-crowds', counts: [8, 12] });
  if (mode !== '--motion-only') for (const count of [8, 12]) {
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
          const path = join(output, `fixed-${count}-${type.toLowerCase()}-${width}.png`);
          const result = await capture(page, count, path);
          assert.equal(result.type, type.toLowerCase());
          results.push({ people: count, ...result });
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
  await motion(origin);
} finally {
  await writeFile(join(output, 'metrics.json'), JSON.stringify(results, null, 2) + '\n');
  await browser.close();
  child.stdin.end();
  assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
}

if (mode === '--motion-only') process.exit(0);
assert.equal(results.length, 4 * widths.length);
for (const result of results) {
  const { visible, folded, more, people, width, type, frames } = result;
  const label = `${people} people at ${width}px in ${type}`;
  assert.ok(frames.length >= 3, `${label}: captured the rendered frames`);
  for (const frame of frames) {
    const { pillLeft, labelRight, tabsRight, trayLeft } = frame;
    assert.ok(pillLeft - labelRight >= 16, `${label}: first pill is ${pillLeft - labelRight}px past the Agents label`);
    assert.ok(pillLeft - tabsRight >= 16, `${label}: first pill is ${pillLeft - tabsRight}px past the tabs`);
    assert.ok(pillLeft >= trayLeft, `${label}: first pill starts inside its tray`);
  }
  assert.equal(visible.length + more, people, label);
  assert.equal(more, folded.length, label);
  assert.equal(new Set([...visible, ...folded]).size, people, label);
  assert.equal([...visible, ...folded].at(-1), 'Tony', label);
  assert.equal(result.addLast, true, label);
  assert.ok(result.lastMargins.every(margin => margin === '0px'), label);
  assert.equal(result.pageWidth, width, label);
}
console.log('PASS desktop tabs, pill gap, complete roster, overflow, add control and phone layout');
