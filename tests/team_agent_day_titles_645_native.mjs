import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
const playwright = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
let browser;
try {
  const { origin } = await control({ method: 'ready' });
  const { long_title: title, long_root: longRoot, short_root: shortRoot } = await control({ method: 'agent-day-titles' });
  assert.equal(title.length, 300);
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1280]) {
    for (const colorScheme of ['light', 'dark']) {
      const phone = width === 390;
      const context = await browser.newContext({ viewport: { width, height: 920 }, hasTouch: phone, colorScheme });
      try {
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        page.setDefaultTimeout(8_000);
        const press = locator => phone ? locator.tap() : locator.click();
        await page.goto(origin + '/?topic=t1');
        await page.locator('body[data-ready=true]').waitFor();
        await press(page.locator('#topic-team-link'));
        await press(page.locator('.topic-agents-page .team-grid').getByRole('button', { name: 'Builder', exact: true }));
        const day = page.locator('[data-agent-view="agent-a"]');
        const longCard = day.locator(`[data-dossier="${longRoot}"]`);
        const shortCard = day.locator(`[data-dossier="${shortRoot}"]`);
        const long = longCard.getByRole('link').first(), short = shortCard.getByRole('link').first();
        await long.waitFor();
        await short.waitFor();
        const inlineLinks = day.locator('.agent-day-location a, .agent-day-waits a, .agent-day-other a');
        for (const selector of ['.agent-day-location', '.agent-day-waits', '.agent-day-other']) {
          await day.locator(`${selector} a`).first().waitFor();
        }
        await page.mouse.move(0, 0);
        const measure = link => link.evaluate(link => {
          const title = link.firstElementChild ?? link;
          const words = getComputedStyle(title), style = getComputedStyle(link);
          const height = title.getBoundingClientRect().height;
          return {
            headingLevel: link.parentElement.tagName,
            color: style.color,
            ink: getComputedStyle(link.closest('.team-agent-day')).color,
            decoration: words.textDecorationLine,
            weight: style.fontWeight,
            clamp: words.webkitLineClamp,
            lines: Math.round(height / parseFloat(words.lineHeight)),
            overflowing: title.scrollHeight > title.clientHeight,
            hitHeight: link.getBoundingClientRect().height,
            hitWidth: link.getBoundingClientRect().width,
          };
        });
        const layout = { engine, width, colorScheme, long: await measure(long), short: await measure(short),
          tooltip: await long.getAttribute('title'),
          inline: await inlineLinks.evaluateAll(links => links.map(link => {
            const accent = document.createElement('span');
            accent.style.color = 'var(--accent)';
            link.parentElement.append(accent);
            const expected = getComputedStyle(accent).color;
            accent.remove();
            const style = getComputedStyle(link);
            return { color: style.color, expected, decoration: style.textDecorationLine };
          })) };
        results.push(layout);
        await day.screenshot({ path: join(output, `${width}-${colorScheme}-day.png`) });
        assert.equal(layout.long.decoration, 'none', 'the dossier title has no underline at rest');
        for (const heading of [layout.long, layout.short]) {
          assert.equal(heading.headingLevel, 'H4');
          assert.equal(heading.decoration, 'none');
          assert.equal(heading.color, heading.ink);
          assert.equal(heading.weight, '600');
          if (phone) assert.ok(heading.hitHeight >= 44 && heading.hitWidth >= 44);
        }
        assert.equal(layout.long.clamp, '2');
        assert.equal(layout.long.lines, 2);
        assert.equal(layout.long.overflowing, true, 'the long title is clamped, leaving text for the ellipsis');
        assert.equal(layout.short.lines, 1);
        assert.equal(layout.short.overflowing, false);
        assert.equal(layout.tooltip, title);
        assert.equal(await long.textContent(), title);
        assert.equal(await short.getAttribute('title'), 'QA');
        assert.ok(layout.inline.every(link => link.color === link.expected && link.decoration === 'underline'));
        const href = new URL(await long.getAttribute('href'), origin);
        assert.equal(href.searchParams.get('topic'), 't1');
        assert.equal(href.searchParams.get('message'), longRoot);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);

        if (phone) {
          await press(long);
        } else {
          await long.hover();
          assert.equal((await measure(long)).decoration, 'underline');
          await page.mouse.move(0, 0);
          if (engine === 'webkit') {
            // The headless macOS browser's default Tab order skips links.
            await page.keyboard.press('Tab');
            await long.focus();
          } else {
            for (let tab = 0; tab < 40 && !await long.evaluate(link => link === document.activeElement); tab++) {
              await page.keyboard.press('Tab');
            }
          }
          assert.ok(await long.evaluate(link => link.matches(':focus-visible')), 'the dossier title gets a keyboard focus indicator');
          assert.equal((await measure(long)).decoration, 'underline');
          await page.keyboard.press('Enter');
        }
        await day.waitFor({ state: 'hidden' });
        await page.locator('#messages').waitFor();
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
}
