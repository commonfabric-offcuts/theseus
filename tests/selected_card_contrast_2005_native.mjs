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
const rows = [], filtered = [], faults = [];
let browser;
try {
  const { origin } = await control({ method: 'ready' });
  browser = await driver.launch({ executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });
  for (const system of ['light', 'dark']) {
    const page = await browser.newPage({ colorScheme: system, viewport: { width: 1280, height: 960 }, deviceScaleFactor: 2, reducedMotion: 'no-preference' });
    page.on('pageerror', error => faults.push(error.message));
    page.setDefaultTimeout(10000);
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
    filtered.push(await filteredCard(page, system));
    await page.close();
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const ended = await exit;
  await writeFile(join(out, 'contrast.json'), JSON.stringify({ engine, rows, filtered, faults }, null, 2));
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

assert.equal(filtered.length, 2);
for (const { system, steps } of filtered) {
  const { fill, pill, mark, ring } = steps[0].pixels;
  console.log(engine, system, 'filtered', fill, pill, mark, ring);
  if (mode === '--control') continue;
  for (const { immediate, first, settled } of steps) {
    for (const state of [immediate, first, settled]) assert.equal(state.opacity, state.selected ? 1 : .25);
  }
  assert.deepEqual(fill, [22, 75, 72]);
  assert.deepEqual(pill.backing, fill);
  assert.deepEqual(mark.backing, fill);
  assert.ok(pill.ratio >= 4.5 && mark.ratio >= 4.5 && ring.ratio >= 3);
}

// Exercise the agent filter and the real modifier-click selection path. The
// screenshot includes card opacity, which a computed text color alone misses.
async function filteredCard(page, system) {
  await page.setViewportSize({ width: 390, height: 844 });
  const modifier = await page.evaluate(async () => {
    const { FolderSelection } = await import('/folder-selection.mjs');
    const { OutcomeTopicCards } = await import('/outcome-topic-cards.mjs');
    const root = document.documentElement;
    root.dataset.look = 'black';
    root.dataset.rails = '';
    delete document.body.dataset.startingPage;
    document.body.innerHTML = '<div class="workspace-layout"><nav class="rail" id="rail"></nav><main id="main">' +
      '<section id="outcome-page" data-outcome-wide data-outcome-tab="topics"><section id="topic-navigation">' +
      '<div class="outcome-topic-cards"></div></section></section></main></div>';
    const host = document.querySelector('.outcome-topic-cards'), rail = document.querySelector('#rail');
    const bootstrap = { authority: {}, limits: { folder_topic_ids: 10 } }, handles = { bootstrap };
    const selection = new FolderSelection({ doc: document, list: rail, host: rail, handles, bootstrap,
      tabStorage: sessionStorage, sessionFenced: () => false, tree: { say() {} } });
    selection.bind(handles);
    const outcome = { id: 'garden' };
    const cards = new OutcomeTopicCards({ host, color: id => id, named: id => id === 'writer' ? 'Alex' : 'Sam',
      selectTopic: (item, card, event) => selection.click(outcome, item, card, event, { surface: cards }) });
    cards.paint({ reader: 'reader', groups: [{ name: 'Topics', rows: ['olive', 'blue', 'rose'].map(id => ({
      href: '/?topic=' + id, item: { id, home: null, aliases: [], title: ({ olive: 'Garden schedule', blue: 'Seed orders', rose: 'New tools' })[id],
        state: 'waiting', waiting_on: [id === 'rose' ? 'another-agent' : 'reader'], latest_message: { author_id: id, author_kind: 'agent',
          writer_id: 'writer', opening: 'Please confirm the planting date.' } },
    })) }] });
    const card = cards.cards.get('olive'), other = cards.cards.get('blue');
    const opacity = node => Number(getComputedStyle(node).opacity);
    window.snapshot = () => ({ selected: card.hasAttribute('data-folder-selected'), opacity: opacity(card),
      neighbor: opacity(other), matching: opacity(cards.cards.get('rose')), dim: card.classList.contains('outcome-topic-dim') });
    host.addEventListener('click', () => {
      window.immediate = window.snapshot();
      requestAnimationFrame(() => { window.firstFrame = window.snapshot(); });
    });
    await document.fonts.ready;
    if (opacity(card) !== 1) throw Error('Unexpected unfiltered opacity');
    cards.filter('another-agent');
    return selection.mac ? 'Meta' : 'Control';
  });
  const target = page.locator('.outcome-topic-card[data-topic-id=olive]');
  await page.waitForFunction(() => window.snapshot().opacity === .25 && window.snapshot().neighbor === .25);
  const steps = [];
  for (const selected of [true, false, true, false]) {
    await page.evaluate(() => { window.firstFrame = null; });
    await target.click({ modifiers: [modifier] });
    await page.waitForFunction(() => window.firstFrame);
    const step = await target.evaluate(async card => {
      await Promise.all(card.getAnimations().map(a => a.finished));
      return { immediate: window.immediate, first: window.firstFrame, settled: window.snapshot() };
    });
    for (const state of Object.values(step)) {
      assert.equal(state.selected, selected);
      assert.equal(state.neighbor, .25);
      assert.equal(state.matching, 1);
      assert.ok(state.dim);
    }
    steps.push(step);
    if (steps.length <= 2) {
      const png = await page.screenshot({ path: join(out, 'black-' + system + (selected ? '-selected.png' : '-deselected.png')) });
      if (selected) step.pixels = await target.evaluate(readPixels, png.toString('base64'));
    }
  }
  return { system, steps };
}

async function readPixels(card, png) {
  const image = new Image();
  image.src = 'data:image/png;base64,' + png;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0);
  const pixels = ctx.getImageData(0, 0, image.width, image.height).data;
  const scale = image.width / innerWidth;
  function rgb(x, y) {
    const i = (y * image.width + x) * 4;
    return Array.from(pixels.slice(i, i + 3));
  }
  function luminance(pixel) {
    const [r, g, b] = pixel.map(c => c / 255).map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
    return .2126 * r + .7152 * g + .0722 * b + .05;
  }
  const box = card.getBoundingClientRect();
  const fill = rgb(Math.floor((box.left + 8) * scale), Math.floor((box.top + box.height / 2) * scale));
  // Sample solid glyph interiors and the straight upper edge of the waiting outline.
  function strongest({ left, right, top, bottom }, edge = false) {
    // A light background behind light text can look like bright ink alone.
    // Check the most common pixel inside each label, away from its border.
    const counts = new Map();
    let ink = fill, backing, most = 0;
    for (let y = Math.ceil((edge ? top - 3 : top + 2) * scale); y < Math.floor((edge ? top - 1 : bottom - 2) * scale); y++) {
      for (let x = Math.ceil((left + 5) * scale); x < Math.floor((right - 5) * scale); x++) {
        const pixel = rgb(x, y);
        if (luminance(pixel) > luminance(ink)) ink = pixel;
        if (!edge) {
          const key = pixel.join(',');
          const count = (counts.get(key) ?? 0) + 1;
          counts.set(key, count);
          if (count > most) { most = count; backing = pixel; }
        }
      }
    }
    return { ink, backing, ratio: luminance(ink) / luminance(fill) };
  }
  const mark = card.querySelector('.outcome-topic-state.mine').getBoundingClientRect();
  return { fill, pill: strongest(card.querySelector('.delegated-for').getBoundingClientRect()),
    mark: strongest(mark), ring: strongest(mark, true) };
}
