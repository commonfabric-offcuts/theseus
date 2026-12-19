// Run from the checkout under test with AIM_PLAYWRIGHT_CORE and AIM_BROWSER.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const output = process.argv[2];
await mkdir(output, { recursive: true });
const engine = process.env.AIM_BROWSER ?? 'chromium';
const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE);
const styles = (await readFile('web/index.html', 'utf8')).match(/<link rel="stylesheet"[^>]*>/g).join('\n');
const browser = await playwright[engine].launch({
  executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT,
});
const agent = 'Gideon’s photographic archive and community exhibition planning assistant';
const results = [], errors = [];
try {
  for (const width of [390, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 844 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(5000);
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', async route => {
      const { origin, pathname } = new URL(route.request().url());
      if (origin !== 'https://bar.test') return route.abort();
      if (pathname === '/') return route.fulfill({ contentType: 'text/html',
        body: '<!doctype html><meta charset="utf-8">' + styles + '<div id="message-windows"></div>' });
      if (!/^\/[\w-]+\.(mjs|css)$/.test(pathname)) return route.abort();
      return route.fulfill({ contentType: pathname.endsWith('css') ? 'text/css' : 'text/javascript',
        body: await readFile(join('web', pathname)) });
    });
    await page.goto('https://bar.test/');
    const bar = await page.evaluateHandle(async name => {
      const { ForYouWindow } = await import('/for-you-window.mjs');
      const item = { root_id: 'r1', topic_id: 't1', workspace_id: 'w1', outcome_color: 'blue',
        topic_title: 'Autumn exhibit and the archive of photographs from the community',
        title: 'Choose a photograph', cover_revision: 1,
        wait: { kind: 'ask', message_id: 'm1', ask_id: 'm1', revision: 1, author_id: 'agent',
          outside: true, outside_owner: 'Gideon', sent_ms: Date.now(),
          text: '**Which photograph** should we display at the entrance of the new exhibition next month?' } };
      const bar = new ForYouWindow({
        layer: document.querySelector('#message-windows'), reader: 'tony',
        read: async () => ({ count: 1, items: [item], next_cursor: null }),
        nameOf: id => id === 'local' ? 'Local' : name, colorOf: () => 'blue', current: () => true,
        boundary: () => ({ composerRight: 0, observe: [] }), dismissed: new Map(),
        changed() {}, notice(error) { throw error; },
      });
      // Phones normally use the chip and sheet. Exercise the real dock in a
      // narrow viewport too, leaving CSS media queries and layout untouched.
      if (innerWidth === 390) bar.desktop = { matches: true };
      await bar.load();
      return bar;
    }, agent);
    const panel = page.locator('.for-you-window');
    const title = panel.locator('.floating-window-title');
    const byline = panel.locator('.floating-window-byline');
    const measure = () => byline.evaluate(line => {
      const tag = line.querySelector('.outside-tag');
      const preview = line.querySelector('.for-you-preview') ?? line;
      const box = tag.getBoundingClientRect(), clip = line.getBoundingClientRect();
      const visible = [box.left + 2, box.right - 2].every(x =>
        document.elementFromPoint(x, box.top + box.height / 2) === tag);
      return { text: line.innerText.replaceAll('\n', ''), visible, ink: getComputedStyle(tag).color,
        truncated: preview.scrollWidth > preview.clientWidth, room: clip.right - box.right,
        fits: box.left >= clip.left && box.right <= clip.right && box.top >= clip.top && box.bottom <= clip.bottom };
    });
    for (const look of ['black', 'paper', 'bookends']) for (const colorScheme of ['light', 'dark']) {
      const key = [width, look, colorScheme].join('-');
      await page.emulateMedia({ colorScheme });
      await page.evaluate(look => {
        if (look === 'bookends') delete document.documentElement.dataset.look;
        else document.documentElement.dataset.look = look;
      }, look);
      await panel.screenshot({ path: join(output, key + '.png') });
      const state = await measure();
      results.push({ key, ...state });
      await title.click();
      assert.equal(await title.getAttribute('aria-expanded'), 'true');
      assert.ok((await byline.innerText()).replaceAll('\n', '').startsWith(' — ' + agent + 'OUTSIDE: Which photograph'));
      await title.click();
      assert.equal(await title.getAttribute('aria-expanded'), 'false');
      assert.equal((await byline.innerText()).replaceAll('\n', ''), state.text);
    }
    // The minimum dock with a new-arrival badge leaves less space than a
    // normal dock even at desktop viewport widths.
    await bar.evaluate(bar => {
      bar.boundary = () => ({ composerRight: innerWidth - 280 - 24, observe: [] });
      bar.foldedArrivals.add('r1');
      bar.paint();
    });
    const key = width + '-minimum-with-arrival';
    assert.equal((await panel.boundingBox()).width, 280);
    assert.equal(await panel.locator('.for-you-new-badge').innerText(), '1 new');
    await panel.screenshot({ path: join(output, key + '.png') });
    results.push({ key, ...await measure() });
    await bar.evaluate(async bar => {
      const { item } = bar.rows.get('r1');
      const local = { ...item, root_id: 'r2', wait: { ...item.wait, author_id: 'local', outside: false } };
      bar.read = async () => ({ count: 1, items: [local], next_cursor: null });
      await bar.load();
    });
    assert.equal(await byline.locator('.outside-tag').count(), 0);
    assert.ok((await byline.innerText()).startsWith(' — Local: Which photograph'));
    await page.close();
  }
  await writeFile(join(output, 'results.json'), JSON.stringify({ engine, version: browser.version(), results, errors }, null, 2));
  assert.deepEqual(errors, []);
  for (const row of results) {
    assert.ok(row.visible && row.fits && row.truncated, JSON.stringify(row));
    assert.ok(row.text.startsWith('OUTSIDE ' + agent + ': Which photograph'), row.key);
  }
  console.log(engine, results.length, 'folded previews passed');
} finally {
  await browser.close();
}
