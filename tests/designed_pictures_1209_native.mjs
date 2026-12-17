import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const output = resolve(process.argv[2]);
const preview = process.argv.includes('--preview');
const designReview = process.argv.includes('--design-review');
const baseline = process.argv.includes('--baseline');
const previewArt = process.env.AIM_1209_ART;
const engine = process.env.AIM_ENGINE ?? 'chromium';
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
await mkdir(output, { recursive: true });

const looks = {
  riso: ['archivo-black', '#e66c44', '#2b1513', '#64261d'],
  editorial: ['fraunces', '#192432', '#f5f0e4', '#cce08b'],
  clipping: ['caveat', '#edf1f0', '#182626', '#225e54'],
  night: ['dm-serif-display', '#161315', '#f5efe7', '#ff8e8c'],
  swiss: ['archivo-black', '#f5f0e4', '#282225', '#8b2e3f'],
  telegram: ['special-elite', '#d7ad75', '#34241c', '#862920'],
  broadsheet: ['playfair-display', '#f5f0e4', '#282225', '#8b2e3f'],
  poster: ['anton', '#e66c44', '#2b1513', '#64261d'],
};
const frames = [];
const title = 'The office closes at five, so please go before then.';
const result = [];
let browser;
try {
  const { origin } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const art = await browser.newPage({ viewport: { width: 1758, height: 450 }, deviceScaleFactor: 1 });
  await art.setContent(`<body style="margin:0;padding:48px 62px;background:#24252b;color:#e7e8eb;font:36px/1.4 system-ui">
    <h1 style="margin:0 0 24px">Ferry schedule for the holidays</h1>
    <p>The first boat leaves East Harbor at 7:10 AM every day except December 25, when there is no service.</p>
    <p>The ticket office is open from 8:00 AM to 5:00 PM, Monday to Friday. Bicycles travel free, and dogs are welcome on the upper deck.</p>
  </body>`);
  const schedule = join(previewArt || output, 'schedule.png');
  if (!previewArt) await art.screenshot({ path: schedule });
  const photos = [];
  for (let n = 0; n < (preview ? 2 : 8); n++) {
    const image = join(previewArt || output, `Harbor-${n + 1}.jpg`);
    if (!previewArt) {
      const jpeg = await art.evaluate(n => {
        const canvas = document.createElement('canvas');
        canvas.width = 800 + n * 20;
        canvas.height = 650;
        const ink = canvas.getContext('2d');
        ink.fillStyle = `hsl(${n * 43 + 16} 75% 36%)`;
        ink.fillRect(0, 0, canvas.width, canvas.height);
        ink.fillStyle = 'white';
        ink.font = 'bold 64px system-ui';
        ink.fillText(`Harbor ${n + 1}`, 50, 112);
        return canvas.toDataURL('image/jpeg', .92).split(',')[1];
      }, n);
      await writeFile(image, Buffer.from(jpeg, 'base64'));
    }
    photos.push({ name: `Harbor ${n + 1}.jpg`, image });
  }
  await art.close();
  const attachments = {
    wide: [{ name: 'Ferry schedule.png', image: schedule }],
    tall: [{ name: 'Tall screenshot.png', png: [480, 2240] }],
    two: photos.slice(0, 2),
    eight: photos,
    'one-word': [{ name: 'Ferry schedule.png', image: schedule }],
    photo: photos.slice(0, 2),
    headline: photos.slice(0, 2),
  };

  for (const [family, [face, ground, ink, accent]] of Object.entries(looks)) {
    const types = preview ? ({ riso: ['wide'], night: ['wide'], clipping: ['wide'], swiss: ['two'] }[family] ?? [])
      : designReview ? ['wide', 'two']
        : ['wide', 'tall', 'two', 'eight', 'photo', 'headline', ...(family === 'poster' ? ['one-word'] : [])];
    for (const type of types) {
      const id = `designed-1209-${family}-${type}`;
      const crop = ['photo', 'headline'].includes(type) ? type : 'whole';
      frames.push({ id, family, type, crop, attachments: attachments[type],
        design: { family, face, palette: { ground, ink, accent }, crop, loudness: 1, seed: 42 } });
    }
  }
  await control({ method: 'navigation_topics', topics: frames.map(({ id }) => ({ id, title: id })) });
  for (const frame of frames) {
    const posted = await control({ method: 'agent_message', sender: 'person', source: 'topic', topic_id: frame.id,
      operation_id: frame.id, body: frame.type === 'one-word' ? 'Harbor!' : title, design: frame.design, attachments: frame.attachments });
    assert.equal(posted.status, 'committed', JSON.stringify(posted));
    frame.message = posted.result.message_id;
  }

  for (const width of preview ? [1280] : designReview ? [1280, 390] : [1280, 390, 320]) {
    const touch = width < 761;
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce',
      hasTouch: touch, isMobile: touch });
    try {
      await context.addInitScript(() => localStorage.setItem('theseus-look', 'black'));
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      for (const frame of frames) {
        await page.goto(origin + '/?topic=' + frame.id);
        await page.locator('body[data-ready=true]').waitFor();
        const card = page.locator(`#messages .message-card[data-id="${frame.message}"]`);
        const design = card.locator(':scope > .designed-card');
        await design.waitFor();
        assert.equal(await design.getAttribute('data-crop'), frame.crop);
        if (preview) {
          await design.locator('img').first().evaluate(image => image.decode());
          if (!baseline) await verify(design, frame, 'feed', width);
          await design.screenshot({ path: join(output, `${frame.family}-${baseline ? 'today' : 'new'}.png`) });
          continue;
        }
        await verify(design, frame, 'feed', width);
        if (designReview) {
          await page.evaluate(() => document.fonts.ready);
          await design.screenshot({ path: join(output, `${width}-${frame.type}-${frame.family}.png`) });
          continue;
        }
        if (frame.family === 'swiss' && frame.type === 'two') {
          await card.getByRole('button', { name: 'See the plain message', exact: true }).click();
          const plain = card.locator(':scope > .card-images[data-whole-pictures]');
          await plain.waitFor();
          assert.equal(await plain.locator('.card-image').count(), 2);
          await card.getByRole('button', { name: 'Hide the plain message', exact: true }).click();
          await plain.waitFor({ state: 'hidden' });
        }
        if (frame.family === 'poster' && ['wide', 'two'].includes(frame.type)) await verifyPicker(page, card, frame, width);
        if (frame.crop === 'whole') {
          // Pop-outs open on desktop. To exercise narrow windows, resize the
          // real window with its handle while leaving the desktop viewport open.
          if (!touch) {
            await card.hover({ position: { x: 12, y: 12 } });
            await card.getByRole('button', { name: 'Pop out message', exact: true }).click();
            const panel = page.locator(`.message-window[data-window-message="${frame.message}"]`);
            const window = panel.locator('.message-card > .designed-card');
            await verify(window, frame, 'window', width);
            for (const narrow of [390, 320]) {
              const size = await panel.boundingBox();
              const grip = await panel.locator('.message-window-resize').boundingBox();
              const minimum = await page.locator('#things').evaluate(node => node.getBoundingClientRect().width || 240);
              const target = Math.max(narrow, minimum);
              if (Math.abs(size.width - target) > 2) {
                await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
                await page.mouse.down();
                await page.mouse.move(grip.x + grip.width / 2 + target - size.width, grip.y + grip.height / 2, { steps: 7 });
                await page.mouse.up();
                await page.waitForFunction(({ id, wanted }) =>
                  Math.abs(document.querySelector(`.message-window[data-window-message="${id}"]`).getBoundingClientRect().width - wanted) < 2,
                { id: frame.message, wanted: target });
              }
              await verify(window, frame, 'window', target);
            }
            await panel.getByRole('button', { name: 'Close (Esc)', exact: true }).click();
          }
          // Right-click the card edge. WebKit may select a word when the
          // pointer is over selectable prose, which keeps the card menu closed.
          await card.click({ button: 'right', position: { x: 6, y: 6 } });
          await page.getByRole('menuitem', { name: 'Open in Reader', exact: true }).press('Enter');
          await verify(page.locator('#reader[open] #source-body > .designed-card'), frame, 'reader', width);
        }
      }
    } finally {
      await context.close();
    }
  }
  if (designReview) await makeReviewSheets(browser);
  await writeFile(join(output, 'geometry.json'), JSON.stringify(result, null, 2));
} finally {
  await browser?.close();
  fixture.kill();
  await exit;
  if (errors()) process.stderr.write(errors());
}


async function makeReviewSheets(browser) {
  const sheet = await browser.newPage({ viewport: { width: 1180, height: 900 }, deviceScaleFactor: 1 });
  try {
    for (const width of [1280, 390]) {
      for (const type of ['wide', 'two']) {
        const cards = [];
        for (const family of Object.keys(looks)) {
          const png = await readFile(join(output, `${width}-${type}-${family}.png`));
          cards.push(`<figure><figcaption>${family}</figcaption><img src="data:image/png;base64,${png.toString('base64')}"></figure>`);
        }
        await sheet.setContent(`<!doctype html><style>
          body { margin: 24px; background: #1e1e22; color: #f6f6f6; font: 16px system-ui; }
          h1 { font-size: 24px; }
          main { display: grid; grid-template-columns: repeat(2, 1fr); gap: 24px; }
          figure { margin: 0; } figcaption { padding-block-end: 8px; text-transform: capitalize; }
          img { display: block; }
        </style><h1>${width} px viewport · ${type === 'wide' ? 'Wide screenshot' : 'Two photographs'}</h1>
        <main>${cards.join('')}</main>`);
        await sheet.locator('img').evaluateAll(images => Promise.all(images.map(image => image.decode())));
        await sheet.screenshot({ fullPage: true, path: join(output, `design-${width}-${type}.png`) });
      }
    }
  } finally {
    await sheet.close();
  }
}

async function verifyPicker(page, card, frame, width) {
  await card.click({ button: 'right', position: { x: 24, y: 18 } });
  await page.getByRole('menuitem', { name: 'Redesign…', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Redesign this card' });
  const choices = picker.locator('.design-picker-option');
  await choices.first().waitFor();
  const crop = picker.getByRole('combobox', { name: 'Picture crop', includeHidden: true });
  for (const option of await choices.all()) {
    const design = option.locator('.designed-card');
    const family = await design.getAttribute('data-family');
    await verify(design, { ...frame, family }, 'picker', width);
  }
  if (frame.type === 'wide') assert.equal(await crop.isVisible(), false);
  else {
    const posterOrPaper = choices.filter({ has: page.locator('[data-family=poster], [data-family=broadsheet], [data-family=clipping]') }).first();
    await posterOrPaper.getByRole('button').click();
    await crop.waitFor();
    assert.deepEqual(await crop.locator('option').allTextContents(), ['Whole image', 'Photo crop', 'Headline crop']);
    await crop.selectOption('headline');
    assert.equal(await posterOrPaper.locator('.designed-card').getAttribute('data-crop'), 'headline');
    await crop.selectOption('whole');
    assert.equal(await posterOrPaper.locator('.designed-card').getAttribute('data-crop'), 'whole');
  }
  await picker.getByRole('button', { name: 'Cancel', exact: true }).click();
}

async function verify(design, frame, surface, width) {
  const whole = frame.crop === 'whole';
  const images = design.locator('.card-image img.image-thumb');
  const expected = frame.attachments.map(picture => picture.name);
  await design.waitFor();
  assert.equal(await design.getAttribute('data-crop'), frame.crop);
  if (frame.type === 'one-word') {
    assert.equal(await design.locator('.design-poster-word').textContent(), 'Harbor!');
    assert.equal(await design.locator('[data-designed-words]').count(), 0);
  }
  for (let index = 0; index < expected.length; index++) {
    const picture = design.locator('.card-image').nth(index);
    await picture.scrollIntoViewIfNeeded();
    const image = images.nth(index);
    await image.waitFor();
    await image.evaluate(img => img.decode());
    if (whole || index > 0)
      await picture.locator('xpath=self::*[@data-picture-loaded]').waitFor({ state: 'attached' });
  }
  const tallFold = design.locator('.card-picture-toggle[aria-expanded=false]');
  if (whole && frame.type === 'tall' && await tallFold.count()) {
    await tallFold.click({ force: surface === 'picker' });
  }
  const facts = await design.evaluate(root => {
    const geometry = [...root.querySelectorAll('img.image-thumb')].map(image => {
      const box = image.getBoundingClientRect(), style = getComputedStyle(image);
      return { name: image.alt, width: box.width, height: box.height, top: box.top, left: box.left,
        natural: image.naturalWidth / image.naturalHeight, fit: style.objectFit, transform: style.transform,
        filter: style.filter, mask: style.maskImage, corners: style.borderRadius };
    });
    const frame = root.getBoundingClientRect();
    const strip = root.querySelector('.design-whole-picture .card-images')?.getBoundingClientRect();
    const heading = root.querySelector('h3');
    const words = root.querySelector('[data-designed-words]');
    const firstImage = root.querySelector('img.image-thumb');
    const copy = root.querySelector('.design-night-copy');
    const clipping = root.querySelector('.design-clipping .design-family-copy');
    const textStyles = [...root.querySelectorAll('h3, .design-riso-lift, .design-swiss-date, .design-night-kicker, [data-designed-words]')].map(node => {
      let base = node;
      while (base.parentElement && getComputedStyle(base).backgroundColor === 'rgba(0, 0, 0, 0)') base = base.parentElement;
      return [getComputedStyle(node).color, getComputedStyle(base).backgroundColor];
    });
    return { geometry, width: frame.width, layoutWidth: root.clientWidth, strip: strip?.width, scroll: root.scrollWidth,
      heading: heading?.textContent, words: words?.textContent, nightVeil: copy && getComputedStyle(copy).backgroundImage,
      nightCopyTop: copy?.getBoundingClientRect().top, noteTop: clipping?.getBoundingClientRect().top,
      firstBottom: firstImage?.getBoundingClientRect().bottom, textStyles,
      collapsed: Boolean(root.querySelector('[data-picture-folded]')) };
  });
  assert.deepEqual(facts.geometry.map(item => item.name), expected);
  if (whole) {
    assert.ok(facts.scroll <= facts.layoutWidth + 1, JSON.stringify({ family: frame.family, surface, ...facts }));
    for (const item of facts.geometry) {
      assert.ok(Math.abs(item.width - item.height * item.natural) < 1, JSON.stringify(item));
      assert.equal(item.fit, 'contain');
      assert.equal(item.filter, 'none');
      assert.equal(item.mask, 'none');
      assert.equal(item.transform, 'none');
      assert.equal(item.corners, '0px');
    }
    assert.equal(facts.collapsed, false);
    if (frame.type === 'wide') assert.ok(Math.abs(facts.geometry[0].width - facts.strip) < .1, JSON.stringify(facts));
    if (facts.heading) assert.equal(facts.words, undefined, 'the same whole headline is not drawn twice');
    if (frame.family === 'night') {
      assert.equal(facts.nightVeil, 'none');
      assert.ok(facts.nightCopyTop >= facts.firstBottom);
    }
    if (frame.family === 'clipping') assert.ok(facts.noteTop >= facts.firstBottom);
    for (const [ink, ground] of facts.textStyles) assert.ok(contrast(ink, ground) >= 4.5, JSON.stringify([ink, ground]));
  } else {
    assert.ok(await design.locator('.design-family-photo, .designed-edition-photo, .broadsheet-photo').count());
    assert.equal(facts.geometry[1].fit, 'contain');
  }
  console.log(`${engine} ${width} ${frame.family} ${frame.type} ${surface}`);
  result.push({ width, family: frame.family, type: frame.type, surface, ...facts });
}

function contrast(ink, paper) {
  const luminance = color => color.match(/\d+/g).slice(0, 3).map(Number).reduce((total, value, index) => {
    const channel = value / 255;
    return total + [.2126, .7152, .0722][index] * (channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4);
  }, 0);
  const a = luminance(ink), b = luminance(paper);
  return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
}
