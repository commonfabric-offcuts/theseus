import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pngPixels } from './png-bands.mjs';

const [output, repo = '.', mode = 'candidate'] = process.argv.slice(2);
assert.ok(output && ['candidate', 'control'].includes(mode));
await mkdir(output, { recursive: true });

const img = '<img class="image-thumb" alt="">';
const card = '<div class="card-images"><span class="card-image">' + img + '</span></div>';
const design = (family, picture, crop = 'photo') =>
  `<article class="message-card" data-designed><div class="designed-card" data-crop="${crop}"><div class="${family}">${picture}</div></div></article>`;
const broadsheet = crop => design('broadsheet-columns', `<figure class="broadsheet-photo">${card}</figure>`, crop);
const family = (kind, crop) => design('design-' + kind, `<div class="design-family-photo">${card}</div>`, crop);
const edition = (kind, crop) => design('designed-edition designed-' + kind,
  `<div class="design-${kind}-copy">Edition</div><figure class="designed-edition-photo">${card}</figure>`, crop);
const crops = {
  notebook: `<div class="notebook-image"><span class="notebook-image-thumb">${img}</span></div>`,
  message: card,
  writing: `<div class="image-strip"><div class="image-choice">${img}</div></div>`,
  broadsheet: broadsheet('photo'),
  poster: family('poster'),
  clipping: family('clipping'),
  editorial: design('design-editorial', `<div class="design-editorial-feature"><div class="design-family-photo">${card}</div></div>`),
  edition: edition('night', 'photo'),
  'swiss-photo': edition('swiss', 'photo'),
  'swiss-whole': edition('swiss', 'whole'),
  things: `<div class="things-thumbs"><a class="thumb">${img}</a></div>`,
  'agent-output': '<div class="agent-output-grid"><a class="file-tile agent-output-photo"><img class="agent-output-image" alt=""><span class="file-name">Image</span></a></div>',
};
const whole = {
  cover: `<span class="cover-payload-image">${img}</span>`,
  'broadsheet-whole': broadsheet('whole'),
  'poster-whole': family('poster', 'whole'),
  'clipping-whole': family('clipping', 'whole'),
  'expanded-message': card.replace('class="card-image"', 'class="card-image" data-image-expanded style="--inline-image-ratio: .45"'),
  deck: `<div class="deck-image">${img}</div>`,
  'notebook-page': `<div class="page-image">${img}</div>`,
  attachment: `<div class="attachment-control">${img}</div>`,
  reader: `<div class="reader-picture" style="--inline-image-ratio: .45">${img}</div>`,
};
const shell = await readFile(join(repo, 'web/index.html'), 'utf8');
const links = shell.match(/<link rel="stylesheet" href="[^"]+">/g).join('\n');
const cells = Object.entries({ ...crops, ...whole }).map(([name, html]) =>
  `<section data-case="${name}"><p>${name}</p>${html}</section>`).join('');
const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">
${links}<link rel="stylesheet" href="/team-agent-cards.css">
<style>
  #messages.crop-fixtures { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(17rem, 100%), 1fr));
    gap: 1rem; padding: 1rem; max-width: 72rem; }
  #messages.crop-fixtures > section { min-width: 0; container-type: inline-size; }
  #messages.crop-fixtures > section > p { margin: 0 0 .25rem; }
  [data-case="agent-output"] .agent-output-photo { width: 6rem; height: 5rem; }
</style></head><body><main id="messages" class="crop-fixtures">${cells}</main></body></html>`;

const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
const report = [];
try {
  for (const width of [390, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 860 }, deviceScaleFactor: 1,
      isMobile: width === 390, hasTouch: width === 390, colorScheme: 'light' });
    await page.route('http://crop-fixture.test/**', async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: html });
      if (!/^\/[\w-]+\.css$/.test(path)) return route.fulfill({ status: 404 });
      return route.fulfill({ contentType: 'text/css', body: await readFile(join(repo, 'web', path.slice(1))) });
    });
    await page.goto('http://crop-fixture.test/');
    const sources = await page.evaluate(() => {
      const picture = (width, height, paint) => {
        const canvas = Object.assign(document.createElement('canvas'), { width, height });
        paint(canvas.getContext('2d'));
        return canvas.toDataURL();
      };
      return {
        tall: picture(1080, 2400, ctx => {
          ctx.fillStyle = '#111';
          ctx.fillRect(0, 0, 1080, 2400);
          ctx.fillStyle = '#ff3030';
          ctx.fillRect(0, 0, 1080, 120);
        }),
        wide: picture(2400, 700, ctx => {
          for (const [color, x] of [['#216046', 0], ['#cd8454', 780], ['#4675bc', 1620]]) {
            ctx.fillStyle = color;
            ctx.fillRect(x, 0, 820, 700);
          }
        }),
      };
    });
    for (const look of ['bookends', 'paper', 'black']) {
      const row = { width, look, crops: {}, whole: {} };
      report.push(row);
      await page.evaluate(look => {
        if (look === 'bookends') delete document.documentElement.dataset.look;
        else document.documentElement.dataset.look = look;
      }, look);
      await page.locator('#messages.crop-fixtures img').evaluateAll(async (images, src) => {
        for (const image of images) image.src = src;
        await Promise.all(images.map(image => image.decode()));
      }, sources.tall);
      for (const name of Object.keys(crops)) {
        const image = page.locator(`[data-case="${name}"] img`);
        const paint = await image.evaluate(el => {
          const { objectFit, objectPosition } = getComputedStyle(el);
          return { objectFit, objectPosition, width: el.clientWidth, height: el.clientHeight };
        });
        const pixels = pngPixels(await image.screenshot({ scale: 'css', timeout: 4000 }));
        const x = Math.floor(pixels.width / 2);
        // Some designed layouts deliberately render the red source band in grayscale.
        const inset = Math.max(0, Math.round((pixels.height - paint.height) / 2)) + 3;
        const topPixel = pixels.pixel(x, inset);
        const middlePixel = pixels.pixel(x, Math.floor(pixels.height / 2));
        const grayscale = name === 'poster' || name.startsWith('swiss');
        const hasBand = grayscale
          ? topPixel[0] - middlePixel[0] > 22
          : topPixel[0] - Math.max(topPixel[1], topPixel[2]) > 42;
        row.crops[name] = { ...paint, hasBand, topPixel, middlePixel };
        const label = `${width} ${look} ${name}`;
        assert.equal(paint.objectFit, 'cover', label);
        assert.equal(paint.objectPosition, mode === 'candidate' ? '50% 0px' : '50% 50%', label);
        assert.equal(hasBand, mode === 'candidate', label);
        await image.evaluate(async (el, src) => { el.src = src; await el.decode(); }, sources.wide);
        const wide = await image.screenshot({ scale: 'css' });
        // Centering vertically must paint the same wide crop when the source
        // already fills the image height, even on a top-anchored tile.
        await image.evaluate(el => { el.style.objectPosition = 'center'; });
        try {
          assert.deepEqual(await image.screenshot({ scale: 'css' }), wide, label + ' wide crop');
        } finally {
          await image.evaluate(el => { el.style.removeProperty('object-position'); });
        }
      }
      for (const name of Object.keys(whole)) {
        const image = page.locator(`[data-case="${name}"] img`);
        const fit = await image.evaluate(el => {
          const { objectFit, objectPosition } = getComputedStyle(el);
          return [objectFit, objectPosition];
        });
        row.whole[name] = fit;
        assert.deepEqual(fit, ['contain', '50% 50%'], `${width} ${look} ${name}`);
      }
      if (look === 'paper') {
        await page.locator('#messages.crop-fixtures img').evaluateAll(async (images, src) => {
          for (const image of images) image.src = src;
          await Promise.all(images.map(image => image.decode()));
        }, sources.tall);
        await page.locator('#messages.crop-fixtures').screenshot({ path: join(output, `${width}-paper.png`), scale: 'css' });
      }
    }
    await page.close();
  }
} finally {
  await browser.close();
  await writeFile(join(output, 'results.json'), JSON.stringify(report, null, 2) + '\n');
}
