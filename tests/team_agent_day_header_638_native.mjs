import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, select = '.'] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const { chromium, webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py', '--long-location']);
const { control, exit, errors } = fixtureControl(fixture);
const topic = 'Prepare the next build with the complete comparison and review evidence carried forward';

try {
  const { origin } = await control({ method: 'ready' });
  for (const [engine, width] of [[webkit, 390], [chromium, 1280]]) {
    if (!new RegExp(select).test(engine.name())) continue;
    const phone = engine === webkit;
    const browser = await engine.launch(phone ? {} : { executablePath: process.env.AIM_CHROME });
    try {
      for (const colorScheme of ['light', 'dark']) {
        const variant = engine.name() + '-' + colorScheme;
        const page = await browser.newPage({
          viewport: { width, height: 850 }, isMobile: phone, hasTouch: phone, colorScheme, reducedMotion: 'reduce',
        });
        const pageErrors = [];
        page.on('pageerror', error => pageErrors.push(error.message));
        page.setDefaultTimeout(8_000);
        const press = locator => phone ? locator.tap() : locator.click();
        await page.goto(origin + '/?topic=t1');
        await page.locator('body[data-ready=true]').waitFor();
        await press(page.locator('#topic-team-link'));
        const openAgent = name => press(page.locator('.topic-agents-page .team-grid').getByRole('button', { name, exact: true }));
        await openAgent('Builder');
        const header = page.locator('[data-agent-view="agent-a"] .agent-day-header');
        const location = header.locator('.agent-day-location');
        const topicLink = location.getByRole('link', { name: topic, exact: true });
        await topicLink.waitFor();
        const layout = await header.evaluate(header => {
          const lines = node => {
            const rows = new Map();
            const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
            const range = document.createRange();
            for (let text = walker.nextNode(); text; text = walker.nextNode()) {
              for (let offset = 0; offset < text.length; offset++) {
                range.setStart(text, offset);
                range.setEnd(text, offset + 1);
                const box = range.getBoundingClientRect();
                const top = Math.round(box.top);
                rows.set(top, (rows.get(top) ?? '') + text.data[offset]);
              }
            }
            return [...rows.entries()].sort(([left], [right]) => left - right).map(([, text]) => text.trim());
          };
          const turn = header.querySelector('.agent-day-turn');
          const location = header.querySelector('.agent-day-location');
          const link = location.querySelector('a');
          const title = link.firstElementChild ?? link;
          return {
            status: lines(turn), location: lines(location),
            statusRow: getComputedStyle(turn).gridRowStart, locationRow: getComputedStyle(location).gridRowStart,
            usesEllipsis: getComputedStyle(title).textOverflow === 'ellipsis' && title.scrollWidth > title.clientWidth,
            linkHeight: link.getBoundingClientRect().height, width: document.documentElement.scrollWidth,
          };
        });
        console.log(variant, JSON.stringify(layout));
        await header.screenshot({ path: join(output, variant + '-hosted.png') });
        assert.equal(layout.width, width);
        assert.equal(layout.location.length, 1, 'the topic fits a single rendered line');
        assert.equal(layout.status.length, 1, 'the turn and runtime fit a single rendered line');
        assert.match(layout.status[0].replace(/\s+/g, ' '), /^In a turn now · \d+ min · Hosted$/);
        assert.equal(layout.location[0], 'Working in ' + topic);
        assert.ok([...layout.location, ...layout.status].every(line => !line.startsWith('·')));
        if (phone) {
          assert.equal(layout.locationRow, '2');
          assert.equal(layout.statusRow, '3');
          assert.equal(layout.usesEllipsis, true);
          assert.ok(layout.linkHeight >= 44, 'the compact topic line keeps a full touch target');
        } else {
          assert.equal(layout.locationRow, '2');
          assert.equal(layout.statusRow, '1');
        }
        assert.equal(await topicLink.getAttribute('href'), '?topic=build-topic&at=latest');
        await press(header.getByRole('button', { name: '‹ Agents', exact: true }));
        await openAgent('Relay');
        const macHeader = page.locator('[data-agent-view="relay"] .agent-day-header');
        const macStatus = await macHeader.locator('.agent-day-turn').textContent();
        assert.match(macStatus.replace(/\s+/g, ' '), /^Wrote .+ ago · On Tony’s Mac$/);
        assert.doesNotMatch(await macHeader.locator('.agent-day-location').textContent(), /On Tony’s Mac|·/);
        assert.deepEqual(pageErrors, []);
        await page.close();
      }
    } finally { await browser.close(); }
  }
} finally {
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
