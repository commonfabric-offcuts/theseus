// From either checkout run node PATH/selected_card_contrast_2005_native.mjs chromium|webkit OUT [--control].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [engine, out, mode] = process.argv.slice(2);
assert(out && ['chromium', 'webkit'].includes(engine));
const driver = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE || 'playwright-core')[engine];
await mkdir(out, { recursive: true });
const html = (await readFile('web/index.html', 'utf8')).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit, errors } = fixtureControl(fixture);
const rows = [], faults = [];
let browser;
try {
  const { origin } = await control({ method: 'ready' });
  browser = await driver.launch({ executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });
  for (const system of ['light', 'dark']) {
    const page = await browser.newPage({ colorScheme: system, viewport: { width: 1280, height: 960 }, reducedMotion: 'reduce' });
    page.on('pageerror', error => faults.push(error.message));
    await page.route('**/cards2005', route => route.fulfill({ contentType: 'text/html', body: html }));
    await page.goto(origin + '/cards2005');
    await page.evaluate(async () => {
      const { OutcomeTopicCards } = await import('/outcome-topic-cards.mjs');
      const { AGENT_PALETTE } = await import('/author-colors.mjs');
      document.body.innerHTML = '<section id="outcome-page" data-outcome-wide data-outcome-tab="topics">' +
        '<div id="topic-navigation"><div class="outcome-topic-cards"></div></div></section>';
      const host = document.querySelector('.outcome-topic-cards');
      const cards = new OutcomeTopicCards({ host, color: id => id, named: id => id === 'writer' ? 'Alex' : 'Sam' });
      const topics = [...AGENT_PALETTE, 'reader'].map(id => ({
        href: '/?topic=' + id, item: { id, title: id, message_count: 10, state: 'waiting', waiting_on: ['reader'],
          latest_message: { author_id: id, author_kind: 'agent', writer_id: 'writer', opening: 'Garden schedule' } },
      }));
      cards.paint({ reader: 'reader', groups: [{ name: 'Topics', rows: topics }] });
      await document.fonts.ready;
    });
    for (const look of ['paper', 'black', 'automatic']) {
      const samples = await page.evaluate(({ look, system }) => {
        const root = document.documentElement;
        root.dataset.highlight = 'yellow';
        if (look === 'automatic') delete root.dataset.look;
        else root.dataset.look = look;
        if (!matchMedia('(prefers-color-scheme: ' + system + ')').matches) throw Error('Wrong system look');
        // Composite the pill over the real card before measuring its text.
        const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
        function luminance(...colors) {
          ctx.clearRect(0, 0, 1, 1);
          for (const color of colors) { ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1); }
          const pixel = ctx.getImageData(0, 0, 1, 1).data;
          if (pixel[3] !== 255) throw Error('Missing opaque card');
          const [r, g, b] = Array.from(pixel, c => c / 255).map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
          return .2126 * r + .7152 * g + .0722 * b + .05;
        }
        const contrast = (a, b) => Math.max(a, b) / Math.min(a, b);
        const samples = [];
        for (const card of document.querySelectorAll('.outcome-topic-card')) {
          const pill = card.querySelector('.delegated-for'), mark = card.querySelector('.outcome-topic-state.mine');
          if (!pill?.getClientRects().length || !mark?.getClientRects().length || mark.textContent !== 'Waiting on you')
            throw Error('Missing byline or reader wait');
          const hue = card.dataset.topicId;
          if (!pill.closest('.' + (hue === 'reader' ? 'person' : 'agent-' + hue))) throw Error('Missing hue ' + hue);
          for (const selected of [false, true, false, true]) {
            card.toggleAttribute('data-folder-selected', selected);
            const style = getComputedStyle(card), p = getComputedStyle(pill), m = getComputedStyle(mark);
            const fill = style.backgroundColor, tag = p.backgroundColor, bg = luminance(fill);
            const ring = m.outlineStyle === 'solid' && parseFloat(m.outlineWidth) >= 1;
            samples.push({ look, system, hue, selected, fill, tag, text: p.color, ink: style.color,
              border: p.borderTopColor, waiting: m.color, edge: ring ? m.outlineColor : null,
              pill: contrast(luminance(fill, tag), luminance(fill, tag, p.color)),
              mark: contrast(bg, luminance(fill, m.color)), ring: ring ? contrast(bg, luminance(fill, m.outlineColor)) : 1 });
          }
        }
        return samples;
      }, { look, system });
      rows.push(...samples);
      if (look === 'paper' && system === 'light') {
        await page.locator('.outcome-topic-card[data-topic-id=olive]').screenshot({ path: join(out, 'selected-olive.png') });
      }
    }
    await page.close();
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const ended = await exit;
  await writeFile(join(out, 'contrast.json'), JSON.stringify({ engine, rows, faults }, null, 2));
  assert.equal(ended.code, 0);
  assert.equal(errors(), '');
}
assert.deepEqual(faults, []);
assert.equal(rows.length, 2 * 3 * 9 * 4);
for (let i = 0; i < rows.length; i += 4) {
  assert.deepEqual(rows[i], rows[i + 2]);
  assert.deepEqual(rows[i + 1], rows[i + 3]);
  assert.equal(rows[i].edge, null);
}
const selected = rows.filter(row => row.selected);
for (const key of ['pill', 'mark', 'ring']) console.log(engine, key, Math.min(...selected.map(row => row[key])));
if (mode !== '--control') for (const row of selected) {
  assert.equal(row.fill, 'rgb(22, 75, 72)');
  assert.equal(row.text, row.ink);
  assert.equal(row.border, row.ink);
  assert.equal(row.waiting, row.ink);
  assert.equal(row.edge, row.ink);
  assert.ok(row.pill >= 4.5 && row.mark >= 4.5 && row.ring >= 3, JSON.stringify(row));
}
