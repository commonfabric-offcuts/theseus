import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [directory, mode = 'candidate'] = process.argv.slice(2);
assert.ok(directory && ['candidate', 'baseline'].includes(mode));
await mkdir(directory, { recursive: true });
const { chromium, webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const families = {
  swiss: 'archivo-black', night: 'dm-serif-display',
  riso: 'archivo-black', telegram: 'special-elite',
};
const specimens = Object.entries(families).map(([family, face]) => ({ family, face, id: 'paint-' + family }));
const results = [], fallback = [];
let fontSwap = null;

function captureFrames({ width, families }) {
  // Message windows are a desktop affordance. Exercise their existing
  // layout and native tear-out at the narrow viewport used by the fit check.
  if (width === 390) {
    const media = window.matchMedia.bind(window);
    window.matchMedia = query => media(query === '(min-width: 761px) and (any-pointer: fine)'
      ? '(any-pointer: fine)' : query);
  }
  // Keep the actual picker but make the option rolls reproducible.
  let random = 835;
  Math.random = () => ((random = (Math.imul(random, 1664525) + 1013904223) >>> 0) / 4294967296);
  const sheetURL = href => href && new URL(href, location.href).pathname.endsWith('/designed-card-layouts-826.css');
  const sample = element => ({
    height: element.offsetHeight,
    width: element.offsetWidth,
    ...(element.classList.contains('designed-telegram') ? {
      dateline: element.querySelector('.design-telegram-header')?.offsetHeight,
      copy: element.querySelector('.designed-edition-words')?.offsetHeight,
      fontStatus: [...document.fonts].find(face => face.family.replaceAll('"', '') === 'Special Elite')?.status,
    } : {}),
    ready: [...document.styleSheets].some(sheet => sheetURL(sheet.href)),
    links: [...document.querySelectorAll('head link[rel=stylesheet]')].filter(link => sheetURL(link.href)).length,
  });
  const surfaceOf = element => {
    if (element.closest('.card-redesign[open] .design-picker-option')) return 'picker';
    if (element.closest('.message-window')) return 'window';
    if (element.closest('#reader[open] #source-body')) return 'reader';
    if (element.closest('#messages')) return 'feed';
    return null;
  };
  const observations = Object.create(null);
  window.firstPaint835 = observations;
  const scan = () => {
    for (const element of document.querySelectorAll('.designed-edition')) {
      const surface = surfaceOf(element), family = families.find(name => element.classList.contains('designed-' + name));
      if (!surface || !family) continue;
      const key = surface + ':' + family;
      if (observations[key] || !(element.offsetHeight > 0)) continue;
      const read = () => element.isConnected ? sample(element) : null;
      const row = observations[key] = { first: read(), read };
      setTimeout(() => { row.settled = read(); }, 1000);
    }
  };
  let requested = false;
  new MutationObserver(() => {
    if (requested) return;
    requested = true;
    requestAnimationFrame(() => { requested = false; scan(); });
  }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['open', 'hidden'] });
}


async function measure(page, key, moment) {
  const deadline = Date.now() + 8500;
  do {
    const result = await page.evaluate(({ key, moment }) => {
      const row = window.firstPaint835?.[key];
      if (moment !== 'fontLoaded') return row?.[moment];
      const sample = row?.read();
      return sample?.fontStatus === 'loaded' ? sample : null;
    }, { key, moment });
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 30));
  } while (Date.now() < deadline);
  assert.fail(key + ' did not report its ' + moment + ' frame');
}

try {
  const { origin, actor } = await control({ method: 'ready' });
  await control({ method: 'navigation_topics', topics: specimens.map(({ id, family }) => ({ id, title: family + ' field notes' })) });
  for (const [index, specimen] of specimens.entries()) {
    const { id, family, face } = specimen;
    const recipient = await control({ method: 'emoji_reactor', topic_id: id, register: index === 0 });
    const posted = await control({ method: 'agent_message', sender: 'person', topic_id: id,
      whole_topic: true, operation_id: id, body: 'The gate opens at noon.\n\nBring a map and a rain jacket.',
      post_args: { addressees: [recipient], intent: 'tell',
        design: { family, face, palette: { ground: '#eee2c5', ink: '#281f16', accent: '#823426' },
          crop: 'whole', loudness: 1, seed: 4 } } });
    assert.equal(posted.status, 'committed', JSON.stringify(posted));
    specimen.message = posted.result.message_id;
    const name = await control({ method: 'stack_act', sender: actor, kind: 'stack.name', message_id: specimen.message,
      operation_id: id + '-name', args: { name: 'Field notes' } });
    assert.equal(name.status, 'committed', JSON.stringify(name));
  }

  for (const [engine, driver, width] of [['chromium', chromium, 1280], ['webkit', webkit, 390]]) {
    const browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    try {
      const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
      // Delay this one real build asset so the cold link race is reproducible
      // even when local CSS would normally arrive in the next frame.
      await context.route('**/designed-card-layouts-826.css', async route => {
        await new Promise(resolve => setTimeout(resolve, 450));
        await route.continue();
      });
      await context.addInitScript(captureFrames, { width, families: Object.keys(families) });
      const page = await context.newPage();
      page.setDefaultTimeout(8500);
      const faults = [];
      page.on('pageerror', error => faults.push(error.message));
      const observe = async (surface, family) => {
        const key = surface + ':' + family;
        const first = await measure(page, key, 'first'), settled = await measure(page, key, 'settled');
        const row = { engine, width, surface, family, first, settled };
        assert.equal(row.settled.links, 1, key + ' uses one layout stylesheet');
        results.push(row);
        console.log(JSON.stringify(row));
      };
      for (const specimen of specimens) {
        const { id, family, message } = specimen, url = origin + '/?topic=' + id;
        await page.goto(url);
        const card = page.locator(`#messages .message-card[data-id="${message}"]`);
        await observe('feed', family);
        const author = card.locator('.message-author');
        if (width === 390) {
          await author.scrollIntoViewIfNeeded();
          const box = await author.boundingBox(), x = box.x + 3, y = box.y + box.height / 2;
          await page.mouse.move(x, y);
          await page.mouse.down();
          await page.mouse.move(x, y + (box.y < 36 ? 24 : -24), { steps: 7 });
          await page.mouse.up();
        } else {
          await author.hover();
          await card.getByRole('button', { name: 'Pop out message', exact: true }).click();
        }
        await observe('window', family);
        await page.locator(`[data-window-message="${message}"] .message-window-close`).click();
        await page.goto(url + '&message=' + message);
        await observe('reader', family);
      }

      const { id, message } = specimens[0], url = origin + '/?topic=' + id;
      await page.goto(url);
      const card = page.locator(`#messages .message-card[data-id="${message}"]`);
      await card.locator('.designed-swiss').waitFor();
      await card.click({ button: 'right', position: { x: 24, y: 18 } });
      await page.getByRole('menuitem', { name: 'Redesign…', exact: true }).click();
      const picker = page.getByRole('dialog', { name: 'Redesign this card' });
      await picker.waitFor();
      const observed = new Set();
      for (const choice of [null, 'Simpler', 'Quieter', 'Angrier', 'Like a newspaper']) {
        if (choice) await picker.getByRole('button', { name: choice, exact: true }).click();
        for (const family of Object.keys(families)) {
          if (observed.has(family) || !await picker.locator('.design-picker-option .designed-' + family).count()) continue;
          await observe('picker', family);
          observed.add(family);
        }
        if (observed.size === specimens.length) break;
      }
      assert.equal(observed.size, specimens.length, 'the actual thumbnails displayed all four affected families');
      if (mode === 'candidate') {
        // The real renderer is also used with documents that do not have the
        // page shell. Render twice into one with only the shared frame link.
        const links = await page.evaluate(async () => {
          const original = document.querySelector('head link[href$="/designed-card.css"]');
          const renderer = new URL('designed-card-layouts-826.mjs', original.href);
          const { additionalCardFamilies } = await import(renderer.href);
          const [, swiss] = additionalCardFamilies(color => color).find(([family]) => family === 'swiss');
          const old = document.implementation.createHTMLDocument('Old shell');
          const bare = document.implementation.createHTMLDocument('No shell');
          const frame = original.cloneNode();
          frame.href = original.href;
          old.head.append(frame);
          const item = { attachments: [] }, copy = { words: () => [], links: () => [] };
          return [old, bare].map(doc => {
            doc.body.append(swiss.draw(doc, item, { title: 'Field notes', copy }));
            doc.body.append(swiss.draw(doc, item, { title: 'Field notes', copy }));
            const sheets = [...doc.querySelectorAll('head link[href$="/designed-card-layouts-826.css"]')];
            return { count: sheets.length, sameBuild: sheets[0]?.href === new URL('designed-card-layouts-826.css', renderer).href };
          });
        });
        assert.deepEqual(links, [{ count: 1, sameBuild: true }, { count: 1, sameBuild: true }]);
        fallback.push({ engine, width, links });
      }
      assert.deepEqual(faults, []);
      await context.close();
    } finally { await browser.close(); }
  }
  const shifts = results.filter(({ first, settled }) => !first.ready || Math.abs(first.height - settled.height) > 3);
  assert.equal(results.length, 32, 'both widths saw four families on each of four surfaces');
  if (mode === 'baseline') {
    for (const surface of ['feed', 'reader']) {
      assert.ok(shifts.some(row => row.surface === surface && !row.first.ready &&
        Math.abs(row.first.height - row.settled.height) > 3), 'old ' + surface + ' shows an actual stylesheet jump');
    }
  } else {
    assert.deepEqual(shifts, [], 'every layout is styled on its first visible frame, within 3 px after settling');
    assert.equal(fallback.length, 2, 'both engines can add the missing link once');

    // A fresh browser and a held response guarantee the first Telegram frame
    // actually uses its fallback instead of picking up a warm Special Elite.
    const browser = await webkit.launch();
    const requested = Promise.withResolvers(), release = Promise.withResolvers();
    const requestTimeout = setTimeout(() => requested.resolve(false), 8500);
    try {
      const context = await browser.newContext({ viewport: { width: 390, height: 900 }, reducedMotion: 'reduce' });
      await context.addInitScript(captureFrames, { width: 390, families: Object.keys(families) });
      await context.route(url => url.pathname.endsWith('/special-elite-latin-400-normal.woff2'), async route => {
        requested.resolve(true);
        await release.promise;
        await route.continue();
      });
      const page = await context.newPage();
      const telegram = specimens.find(({ family }) => family === 'telegram');
      await page.goto(origin + '/?topic=' + telegram.id, { waitUntil: 'domcontentloaded' });
      const first = await measure(page, 'feed:telegram', 'first');
      assert.ok(first.ready && first.fontStatus && first.fontStatus !== 'loaded',
        'the narrow Telegram paints while the Special Elite response is held');
      assert.equal(await requested.promise, true, 'the fixture intercepted Special Elite');
      release.resolve();
      const settled = await measure(page, 'feed:telegram', 'fontLoaded');
      assert.equal(settled.dateline, first.dateline, 'the dateline takes the same lines in both faces');
      assert.ok(Math.abs(settled.height - first.height) <= 3, 'a late font does not jump the whole card');
      fontSwap = { engine: 'webkit', width: 390, first, settled };
      console.log(JSON.stringify({ fontSwap }));
    } finally {
      clearTimeout(requestTimeout);
      release.resolve();
      await browser.close();
    }
  }
} finally {
  fixture.stdin.end();
  const cleanup = await exit;
  await writeFile(join(directory, 'measurements.json'), JSON.stringify({ mode, results, fallback, fontSwap, cleanup }, null, 2));
  assert.deepEqual(cleanup, { code: 0, signal: null }, errors());
  assert.equal(errors(), '');
}
