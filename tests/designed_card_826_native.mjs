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
const title = 'Netanyahu is officially kaput';
const body = 'Two lines of commentary for the front page.\nKeep the originally written words.\n\n[BBC News](https://www.bbc.com/news)';
const patterns = {
  swiss: { face: 'archivo-black', palette: { ground: '#f9f5ec', ink: '#18181a', accent: '#b32c24' }, font: 'Archivo Black' },
  night: { face: 'dm-serif-display', palette: { ground: '#171b26', ink: '#e0dbc6', accent: '#e0bc84' }, font: 'DM Serif Display' },
  riso: { face: 'archivo-black', palette: { ground: '#f6eee0', ink: '#292049', accent: '#a51b44' }, font: 'Archivo Black' },
  telegram: { face: 'special-elite', palette: { ground: '#eee2c5', ink: '#281f16', accent: '#823426' }, font: 'Special Elite' },
};
const keys = Object.keys(patterns);
const topics = keys.map(family => ({ id: 'print-' + family, title: 'Fixture ' + family }));
const results = [];

// Measure the actual raster behind the text. Hiding only each line's ink
// leaves the image, gradient and all text positions unchanged.
async function nightContrast(frame) {
  const measure = await frame.evaluate(root => {
    const outer = root.getBoundingClientRect();
    const copy = root.querySelector('.design-night-copy');
    const visible = [...copy.children];
    const nodes = [visible[0], visible[1], ...copy.querySelectorAll('.md-p, a')].filter(Boolean);
    const checks = nodes.flatMap(node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const ink = getComputedStyle(node).color.match(/\d+/g).slice(0, 3).map(Number);
      return [...range.getClientRects()].map(box => ({
        ink, left: box.left - outer.left, top: box.top - outer.top,
        right: box.right - outer.left, bottom: box.bottom - outer.top,
      }));
    });
    visible.forEach(node => { node.style.visibility = 'hidden'; });
    return {
      checks, alpha: Number(copy.closest('.designed-night').style.getPropertyValue('--night-opacity')),
      gradient: getComputedStyle(copy).backgroundImage,
    };
  });
  let screenshot;
  try {
    screenshot = await frame.screenshot({ scale: 'css' });
  } finally {
    await frame.locator('.design-night-copy > *').evaluateAll(nodes =>
      nodes.forEach(node => node.style.removeProperty('visibility')));
  }
  const sample = await frame.evaluate(async (_root, { image, checks }) => {
    const bitmap = new Image();
    bitmap.src = 'data:image/png;base64,' + image;
    await bitmap.decode();
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const painter = canvas.getContext('2d');
    painter.drawImage(bitmap, 0, 0);
    const { data } = painter.getImageData(0, 0, bitmap.width, bitmap.height);
    const luminance = rgb => rgb.reduce((sum, channel, index) => {
      const c = channel / 255;
      return sum + [.2126, .7152, .0722][index] * (c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
    }, 0);
    const colors = new Set();
    let minimum = Infinity, count = 0;
    for (const { ink, left, top, right, bottom } of checks) {
      const emitted = luminance(ink);
      for (let y = Math.max(0, Math.ceil(top)); y < Math.min(bottom, bitmap.height); y += 2) {
        for (let x = Math.max(0, Math.ceil(left)); x < Math.min(right, bitmap.width); x += 2) {
          const i = 4 * (x + y * bitmap.width);
          const background = [data[i], data[i + 1], data[i + 2]];
          colors.add(background.join(','));
          const backing = luminance(background);
          minimum = Math.min(minimum, (Math.max(backing, emitted) + .05) / (Math.min(backing, emitted) + .05));
          count++;
        }
      }
    }
    return { minimum, count, measuredBackgrounds: colors.size };
  }, { image: screenshot.toString('base64'), checks: measure.checks });
  assert.match(measure.gradient, /linear-gradient/);
  assert.ok(sample.count > 200, 'sample actual gradient pixels behind the words');
  assert.ok(sample.minimum >= 4.5, JSON.stringify(sample));
  return { ...sample, alpha: measure.alpha, gradient: measure.gradient };
}

async function risoPhotoInk(photo) {
  const picture = await photo.screenshot({ scale: 'css' });
  return photo.evaluate(async (root, image) => {
    const bitmap = new Image();
    bitmap.src = 'data:image/png;base64,' + image;
    await bitmap.decode();
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const painter = canvas.getContext('2d');
    painter.drawImage(bitmap, 0, 0);
    const { data } = painter.getImageData(0, 0, bitmap.width, bitmap.height);
    const style = getComputedStyle(root);
    const rgb = name => style.getPropertyValue(name).trim().slice(1).match(/../g).map(value => parseInt(value, 16));
    const ink = rgb('--design-ink'), stock = rgb('--design-ground');
    const matches = (pixel, target) => pixel.every((channel, index) => Math.abs(channel - target[index]) <= 3);
    const bandWidth = Math.floor(bitmap.width / 32) * 4;
    const bands = Array(8).fill(0);
    let inkDots = 0, paper = 0;
    for (let index = 0; index < data.length; index += 4) {
      const pixel = [data[index], data[index + 1], data[index + 2]];
      if (matches(pixel, ink)) {
        inkDots++;
        const column = (index / 4) % bitmap.width;
        if (column < bandWidth * bands.length) bands[Math.floor(column / bandWidth)]++;
      }
      if (matches(pixel, stock)) paper++;
    }
    return { inkDots, paper, ink, stock, pixels: data.length / 4,
      photoVariation: (Math.max(...bands) - Math.min(...bands)) / (bandWidth * bitmap.height) };
  }, picture.toString('base64'));
}

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  await control({ method: 'navigation_topics', topics });
  const designs = new Map();
  for (const [index, topic] of topics.entries()) {
    const family = keys[index];
    const posted = await control({ method: 'agent_message', sender: agent, topic_id: topic.id, join: true, source: 'topic',
      addressees: [actor], intent: 'tell', operation_id: topic.id,
      body, divergence_reason: 'Isolated layout check.', attachments: [{ name: 'Screenshot.png', image: 'screen.png' }] });
    assert.equal(posted.status, 'committed', JSON.stringify(posted));
    topic.root = posted.result.message_id;
    const named = await control({ method: 'stack_act', sender: agent, kind: 'stack.name',
      message_id: topic.root, operation_id: 'name-' + topic.id, args: { name: title } });
    assert.equal(named.status, 'committed', JSON.stringify(named));
    designs.set(topic.root, { family, face: patterns[family].face, palette: patterns[family].palette, crop: 'whole', loudness: 1, seed: 42 });
  }
  for (const [width, driver] of [[1280, chromium], [390, webkit]]) {
    const phone = width === 390;
    const browser = await driver.launch(phone ? {} : { executablePath: process.env.AIM_CHROME });
    try {
      for (const colorScheme of ['light', 'dark']) {
        const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: phone, hasTouch: phone,
          colorScheme, reducedMotion: 'reduce' });
        const page = await context.newPage();
        const facts = { width, colorScheme, cards: [], pageErrors: [], leavingReadCancellations: [] };
        results.push(facts);
        try {
          page.setDefaultTimeout(8500);
          let leaving = false, reads = 0;
          page.on('pageerror', error => {
            const line = (error.stack ?? error.message).split('\n')[0];
            if (phone && leaving && line === `Fetch API cannot load ${origin}/api/view due to access control checks.`) {
              facts.leavingReadCancellations.push(line);
            } else facts.pageErrors.push(error.stack ?? error.message);
          });
          await page.route('**/api/view', async route => {
            const { name } = route.request().postDataJSON();
            if (!['topic_opening', 'topic_dossiers', 'topic_messages'].includes(name)) return route.continue();
            const response = await route.fetch();
            const payload = await response.json();
            for (const item of (name === 'topic_opening' ? payload.feed?.items : payload.items) ?? []) {
              if (designs.has(item.id)) {
                item.design = designs.get(item.id);
                reads++;
              }
            }
            return route.fulfill({ response, json: payload });
          });
          for (const [index, topic] of topics.entries()) {
            const family = keys[index], opened = reads;
            leaving = true;
            try {
              await page.goto(origin + '/?topic=' + topic.id);
              await page.locator('body[data-ready=true]').waitFor();
            } finally { leaving = false; }
            const card = page.locator(`#messages .message-card[data-id="${topic.root}"]`);
            await card.waitFor();
            assert.ok(reads > opened, family + ' used the designated Core fixture field');
            const original = card.locator(':scope > .message-preview');
            const exact = () => original.evaluate(async words => (await import('/message-format.mjs')).drawnText(words));
            assert.equal(await exact(), body);
            const frame = card.locator(':scope > .designed-card');
            if (mode === 'baseline') {
              assert.equal(await frame.count(), 0);
              continue;
            }
            await frame.locator(`.designed-${family}`).waitFor();
            const picture = frame.locator('.designed-edition-photo img.image-thumb');
            await picture.waitFor();
            await picture.evaluate(img => img.decode());
            const appearance = await frame.evaluate(async (el, family) => {
              await document.fonts.ready;
              const root = el.querySelector('.designed-edition');
              const body = root.querySelector('.designed-edition-words');
              const h = root.querySelector('h3');
              const img = root.querySelector('img');
              const layout = root.getBoundingClientRect();
              const foreground = [...root.querySelectorAll('h3, .design-swiss-date, .design-riso-lift, .design-night-kicker, .design-telegram-header, .design-telegram-address, .design-telegram-stamp, .designed-edition-words, a')];
              return { height: layout.height, width: layout.width, scroll: root.scrollWidth,
                viewport: document.documentElement.scrollWidth,
                body: [...body.children].map(block => block.textContent).join('\n\n'), bodyCase: getComputedStyle(body).textTransform,
                heading: h?.textContent ?? null,
                font: getComputedStyle(family === 'telegram' ? body : h).fontFamily,
                loadedFonts: [...document.fonts].filter(face => face.status === 'loaded')
                  .map(face => face.family.replace(/["']/g, '')),
                photo: [img.getBoundingClientRect().width, img.getBoundingClientRect().height, img.getBoundingClientRect().top],
                copyY: root.firstElementChild.getBoundingClientRect().top,
                ink: foreground.map(node => {
                  let backing = node, style = getComputedStyle(backing);
                  while (style.backgroundColor === 'rgba(0, 0, 0, 0)' && backing !== root) {
                    backing = backing.parentElement;
                    style = getComputedStyle(backing);
                  }
                  return [getComputedStyle(node).color, style.backgroundColor];
                }),
              };
            }, family);
            const caseFacts = { family, ...appearance };
            facts.cards.push(caseFacts);
            assert.ok(appearance.scroll <= Math.ceil(appearance.width) + 1);
            assert.ok(appearance.viewport <= width);
            assert.match(appearance.font, new RegExp(patterns[family].font));
            assert.ok(appearance.loadedFonts.includes(patterns[family].font), appearance.loadedFonts.join(', '));
            assert.equal(appearance.heading, family === 'telegram' ? null : title);
            if (family === 'swiss') {
              assert.equal(await frame.locator('h3').evaluate(el => getComputedStyle(el).textTransform), 'lowercase');
              if (phone) assert.ok(appearance.photo[2] > appearance.copyY);
              else assert.equal(appearance.photo[2], appearance.copyY);
            }
            if (family === 'riso') {
              assert.equal(await frame.locator('.design-riso-lift').textContent(), 'kaput');
              caseFacts.risoPhoto = await risoPhotoInk(frame.locator('.designed-edition-photo .card-image'));
              assert.ok(caseFacts.risoPhoto.inkDots > 20 && caseFacts.risoPhoto.paper > caseFacts.risoPhoto.pixels / 2,
                'the image prints in the first ink with paper between dots: ' + JSON.stringify(caseFacts.risoPhoto));
              assert.ok(caseFacts.risoPhoto.photoVariation > .005,
                'ink coverage varies across the image: ' + JSON.stringify(caseFacts.risoPhoto));
            }
            if (family === 'telegram') {
              assert.equal(appearance.bodyCase, 'uppercase');
              assert.match(appearance.body, /^Two lines of commentary for the front page\.\s+Keep the originally written words\.\s+BBC News$/);
              await frame.getByText('Received', { exact: true }).waitFor();
            }
            if (family === 'night') {
              caseFacts.gradient = await nightContrast(frame);
              assert.ok(caseFacts.gradient.measuredBackgrounds > 1, 'the caption area has a real gradient over the image');
            } else {
              const ratios = await frame.evaluate((_el, colors) => {
                const luminance = rgb => rgb.match(/\d+/g).slice(0, 3).reduce((n, val, i) => {
                  const v = Number(val) / 255;
                  return n + [.2126, .7152, .0722][i] * (v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
                }, 0);
                return colors.map(([ink, ground]) => {
                  const [low, high] = [luminance(ink), luminance(ground)].sort((a, b) => a - b);
                  return (high + .05) / (low + .05);
                });
              }, appearance.ink);
              assert.ok(ratios.every(ratio => ratio >= 4.5), JSON.stringify(ratios));
              caseFacts.minimum = Math.min(...ratios);
            }
            await frame.screenshot({ path: join(directory, `${family}-${width}-${colorScheme}.png`) });
            if (family === 'riso' && !phone) {
              await picture.press('Enter');
              const imageWindow = page.locator('.image-window');
              const originalPhoto = imageWindow.locator('img');
              await originalPhoto.waitFor();
              assert.equal(await originalPhoto.evaluate(img => img.naturalWidth), await picture.evaluate(img => img.naturalWidth));
              assert.equal(await originalPhoto.evaluate(img => getComputedStyle(img).filter), 'none');
              await imageWindow.getByRole('button', { name: 'Close window', exact: true }).click();
              await imageWindow.waitFor({ state: 'detached' });
              caseFacts.opensOriginalPhoto = true;
            }
            const toggle = card.getByRole('button', { name: 'See the plain message' });
            if (phone) await toggle.tap();
            else await toggle.click();
            assert.equal(await original.getAttribute('hidden'), null);
            assert.equal(await exact(), body);
          }
          assert.deepEqual(facts.pageErrors, []);
        } catch (error) {
          facts.failure = error.stack;
          await page.screenshot({ path: join(directory, `failure-${width}-${colorScheme}.png`) });
          throw error;
        } finally {
          await context.close();
        }
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  fixture.stdin.end();
  await writeFile(join(directory, 'report.json'), JSON.stringify(results, null, 2) + '\n');
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  assert.equal(errors(), '');
}
