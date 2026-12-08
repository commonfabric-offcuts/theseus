import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, pattern = '.'] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const fixtureProcess = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
const fixture = fixtureControl(fixtureProcess);
const report = [];

function picture(scope) {
  return scope.evaluate(group => ({
    class: group.className,
    role: group.getAttribute('role'),
    tabs: [...group.querySelectorAll('button')].map(button => {
      const style = getComputedStyle(button);
      return { class: button.className, role: button.getAttribute('role'), tabIndex: button.tabIndex,
        label: button.getAttribute('aria-label'), text: button.innerText, checked: button.getAttribute('aria-checked'),
        count: button.querySelector('.topic-agents-count')?.textContent ?? null,
        style: { font: style.font, borderRadius: style.borderRadius, color: style.color, line: style.borderBottom,
          background: style.backgroundColor, minHeight: style.minHeight } };
    }),
  }));
}

try {
  const { origin } = await fixture.control({ method: 'ready' });
  for (const [engine, width] of [[chromium, 1280], [webkit, 390]]) {
    const themes = ['light', 'dark'].filter(theme => new RegExp(pattern).test(`${width}-${theme}`));
    if (!themes.length) continue;
    const phone = width === 390;
    const browser = await (phone ? engine.launch() : engine.launch({ executablePath: process.env.AIM_CHROME }));
    try {
      for (const colorScheme of themes) {
        const label = `${width}-${colorScheme}`;
        const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme,
          hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
        const row = { label, pages: {}, errors: [] };
        report.push(row);
        try {
          const page = await context.newPage();
          page.setDefaultTimeout(7000);
          page.on('pageerror', error => row.errors.push(error.message));
          const press = button => phone ? button.tap() : button.click();
          const group = page.locator('[aria-label="Agents shown"]');
          const team = group.getByRole('radio', { name: /^This team · \d+$/ });
          const all = group.getByRole('radio', { name: /^All agents · \d+$/ });
          for (const view of ['topic', 'team']) {
            await page.goto(origin + (view === 'topic' ? '/?topic=t1' : '/?team=w1'));
            await page.locator('body[data-ready=true]').waitFor();
            if (view === 'topic') await press(page.locator('#topic-team-link'));
            await group.waitFor();
            row.pages[view] = { initial: await picture(group) };
            if (view === 'team') assert.deepEqual(row.pages.team.initial, row.pages.topic.initial,
              'Team and topic Agents use the same scope markup and computed styles');
            const rule = view === 'topic' ? group.locator('..') : group;
            assert.equal(await rule.evaluate(node => getComputedStyle(node).borderBottomWidth), '1px');
            const grid = page.locator('#team-page .team-grid:not(.team-candidates)').first();
            const geometry = await rule.evaluate((node, grid) => {
              const controls = node.getBoundingClientRect(), cards = grid.getBoundingClientRect();
              return { left: Math.abs(controls.left - cards.left), right: Math.abs(controls.right - cards.right),
                overflow: document.documentElement.scrollWidth > innerWidth };
            }, await grid.elementHandle());
            assert.ok(geometry.left < 1 && geometry.right < 1 && !geometry.overflow, JSON.stringify(geometry));
            for (const tab of [team, all]) {
              const box = await tab.boundingBox();
              assert.ok(box.height >= 44 && box.width >= 44, JSON.stringify(box));
            }
            const filters = page.locator('.team-filters');
            if (view === 'team') {
              row.filters = await filters.getByRole('button').evaluateAll(buttons => buttons.map(button => ({
                text: button.textContent, class: button.className, selected: button.getAttribute('aria-pressed'),
              })));
              assert.ok(row.filters.every(button => button.class === 'team-filter'));
              assert.deepEqual(row.filters.map(button => button.text.split(' · ')[0]),
                ['Everyone', 'Hosted', "On Tony's Mac", 'Retired']);
              assert.deepEqual(row.filters.map(button => button.selected), ['true', 'false', 'false', 'false']);
            } else assert.equal(await filters.isVisible(), false);
            await page.screenshot({ path: join(output, `${label}-${view}.png`) });

            const hosted = filters.getByRole('button', { name: /^Hosted · / });
            if (view === 'team') await press(hosted);
            await team.focus();
            await page.keyboard.press('ArrowRight');
            assert.equal(await all.evaluate(node => node === document.activeElement), true);
            await page.locator('.team-outside-card[data-outside-actor=visitor]').waitFor();
            row.pages[view].outside = await picture(group);
            if (view === 'team') assert.deepEqual(row.pages.team.outside, row.pages.topic.outside);
            assert.deepEqual(row.pages[view].outside.tabs.map(tab => [tab.checked, tab.tabIndex]), [['false', -1], ['true', 0]]);
            await page.keyboard.press('Shift+Tab');
            await page.keyboard.press('Tab');
            assert.equal(await all.evaluate(node => node === document.activeElement), true);
            await page.keyboard.press('ArrowLeft');
            assert.equal(await team.evaluate(node => node === document.activeElement), true);
            assert.deepEqual(await picture(group), row.pages[view].initial);
            await page.locator('.team-additions').waitFor({ state: 'hidden' });
            if (view === 'team') assert.equal(await hosted.getAttribute('aria-pressed'), 'true');
            if (phone) {
              await press(all);
              await page.locator('.team-outside-card[data-outside-actor=visitor]').waitFor();
              await press(team);
              await page.locator('.team-additions').waitFor({ state: 'hidden' });
            }
          }
          assert.deepEqual(row.errors, []);
          row.passed = true;
        } catch (error) {
          row.failure = error.stack;
        } finally {
          await context.close();
        }
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  fixtureProcess.stdin.end();
  const fixtureExit = await fixture.exit;
  await writeFile(join(output, 'result.json'), JSON.stringify({ cases: report, fixtureExit }, null, 2) + '\n');
}
assert.ok(report.length);
assert.deepEqual(report.filter(result => !result.passed).map(result => [result.label, result.failure]), []);
