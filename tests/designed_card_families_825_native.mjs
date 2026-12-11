import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pngPixels } from './png-bands.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output] = process.argv.slice(2);
assert.ok(output, 'Provide an evidence directory.');
await mkdir(output, { recursive: true });

const title = 'Netanyahu is officially kaput';
const url = 'https://www.bbc.com/news';
const words = 'Passing this along because the headline made me stop.\nHere is the story I was reading.\n\n' + url;
const designs = [
  { family: 'poster', face: 'anton', palette: { ground: '#e66c44', ink: '#2b1513', accent: '#64261d' } },
  { family: 'clipping', face: 'caveat', palette: { ground: '#d7ad75', ink: '#34241c', accent: '#862920' } },
  { family: 'editorial', face: 'fraunces', palette: { ground: '#f5f0e4', ink: '#282225', accent: '#8b2e3f' } },
];
const extraChecks = [
  { key: 'poster-markdown', name: title + ' —', body: words + '\n\n```\nA line of code on checked paper.\n```',
    design: { ...designs[0], palette: { ground: '#ffffff', ink: '#767676', accent: '#767676' } } },
  { key: 'poster-missing-image', body: words, missingImage: true,
    design: { ...designs[0], palette: { ground: '#111111', ink: '#eeeeee', accent: '#eeeeee' } } },
  { key: 'poster-black', body: words,
    design: { ...designs[0], palette: { ground: '#000000', ink: '#eeeeee', accent: '#eeeeee' } } },
  { key: 'clipping-missing-image', body: words, missingImage: true,
    design: { ...designs[1], palette: { ground: '#241c12', ink: '#eeeeee', accent: '#eeeeee' } } },
  { key: 'clipping-missing-image-threshold', body: words, missingImage: true,
    design: { ...designs[1], palette: { ground: '#ffffff', ink: '#767676', accent: '#767676' } } },
];
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);

function readability(root) {
  const rgb = value => value.match(/[\d.]+/g)?.map(Number) ?? [];
  const light = channels => channels.slice(0, 3).map(value => {
    const channel = value / 255;
    return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
  }).reduce((sum, channel, index) => sum + channel * [.2126, .7152, .0722][index], 0);
  const contrast = (ink, paper) => {
    const foreground = light(ink), background = light(paper);
    return (Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05);
  };
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const boxes = [], pairs = [];
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    if (!text.textContent.trim()) continue;
    const range = document.createRange();
    range.selectNode(text);
    if (!range.getClientRects().length) continue;
    const ink = rgb(getComputedStyle(text.parentElement).color);
    for (let background = text.parentElement; background; background = background.parentElement) {
      const paper = rgb(getComputedStyle(background).backgroundColor);
      if (paper.length < 3 || paper[3] === 0) continue;
      pairs.push({ text: text.textContent.trim(), ratio: contrast(ink, paper) });
      break;
    }
    for (const box of range.getClientRects()) boxes.push([box.left, box.right]);
  }
  const outer = root.getBoundingClientRect();
  return { contrast: pairs, overflow: boxes.some(([left, right]) => left < outer.left - 1 || right > outer.right + 1),
    pageOverflow: document.documentElement.scrollWidth > innerWidth + 1 };
}

try {
  const { origin, actor } = await control({ method: 'ready' });
  const roots = new Map();
  for (const { key, body, design, missingImage, name = title } of [
    ...designs.map(design => ({ key: design.family, body: words, design })), ...extraChecks,
  ]) {
    const topic = 'design825-' + key;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Designed family fixture' }] });
    const sent = await control({ method: 'agent_message', topic_id: topic, operation_id: topic + '-send', sender: 'person',
      source: 'topic', read: true, body, attachments: [{ name: 'Story screenshot.png', image: 'screen.png' }] });
    assert.equal(sent.status, 'committed', JSON.stringify(sent));
    const id = sent.result.message_id;
    const named = await control({ method: 'stack_act', sender: actor, kind: 'stack.name',
      operation_id: topic + '-name', message_id: id, args: { name } });
    assert.equal(named.status, 'committed', JSON.stringify(named));
    roots.set(topic, { id, key, body, missingImage, design: { ...design, crop: 'whole', loudness: 1, seed: 42 } });
  }

  for (const [width, engine] of [[1280, chromium], [390, webkit]]) {
    const phone = width === 390;
    const browser = await engine.launch(phone ? {} : { executablePath: process.env.AIM_CHROME });
    try {
      for (const theme of ['light', 'dark']) for (const [topic, { id, key, body, missingImage, design }] of roots) {
        const checkThreshold = key === 'clipping-missing-image-threshold';
        if (key !== design.family && !checkThreshold && (phone || theme !== 'dark')) continue;
        const page = await browser.newPage({ viewport: { width, height: 875 }, isMobile: phone,
          hasTouch: phone, colorScheme: theme, reducedMotion: 'reduce' });
        page.setDefaultTimeout(9000);
        const faults = [];
        page.on('pageerror', error => faults.push(error.message));
        await page.addInitScript(look => localStorage.setItem('theseus-look', look), theme === 'light' ? 'paper' : 'bookends');
        try {
          if (missingImage) {
            await page.route('**/api/media/read', route => route.fulfill({
              status: 404, json: { error: { code: 'NOT_FOUND', message: 'Fixture image unavailable.' } },
            }));
          }
          // The page accepts the same message shape as Core 820. This fixture
          // supplies the design so these page checks can run before it ships.
          let provided = false;
          await page.route('**/api/view', async route => {
            const query = route.request().postDataJSON();
            if (!['topic_opening', 'topic_dossiers', 'topic_messages'].includes(query.name) ||
                query.args?.topic_id !== topic) return route.continue();
            const response = await route.fetch();
            const value = await response.json();
            const message = (value.feed?.items ?? value.items)?.find(item => item.id === id);
            if (message) { message.design = design; provided = true; }
            await route.fulfill({ response, json: value });
          });
          await page.goto(origin + '/?topic=' + topic);
          const card = page.locator('#messages .message-card[data-id="' + id + '"]');
          const layout = card.locator('.design-' + design.family);
          await layout.waitFor();
          assert.equal(provided, true);
          await layout.scrollIntoViewIfNeeded();
          const figure = layout.locator('.design-family-photo');
          const image = figure.locator('img');
          if (missingImage) {
            const fallback = figure.locator('.card-image-name');
            await fallback.waitFor();
            assert.equal(await fallback.textContent(), 'Story screenshot.png');
            assert.equal(await figure.evaluate(node => getComputedStyle(node, '::after').content), 'none');
            if (checkThreshold) {
              const backing = await fallback.evaluate(node => {
                const label = getComputedStyle(node);
                const card = getComputedStyle(node.closest('.design-clipping'));
                return { color: label.color, ground: label.backgroundColor, texture: label.backgroundImage,
                  paperTexture: card.backgroundImage };
              });
              assert.match(backing.paperTexture, /repeating-linear-gradient/);
              assert.equal(backing.color, 'rgb(118, 118, 118)');
              assert.equal(backing.ground, 'rgb(255, 255, 255)', 'the label has its own opaque palette ground');
              assert.equal(backing.texture, 'none');
            }
          } else {
            await image.waitFor();
            await image.evaluate(node => node.decode());
            if (key === 'poster-black') {
              const photo = pngPixels(await figure.screenshot());
              const levels = [];
              for (const x of [.25, .5, .75]) for (const y of [.25, .5, .75]) {
                levels.push(photo.pixel(Math.floor(photo.width * x), Math.floor(photo.height * y))[0]);
              }
              assert.ok(Math.max(...levels) - Math.min(...levels) >= 12, JSON.stringify(levels));
            }
            if (!phone && theme === 'light') {
              await image.focus();
              assert.equal(await image.evaluate(node => document.activeElement === node), true);
              assert.equal(await figure.evaluate(node => getComputedStyle(node).outlineWidth), '2px');
              await image.evaluate(node => node.blur());
            }
          }
          const copy = layout.locator('.design-family-copy');
          assert.match(await copy.textContent(), /Passing this along/);
          assert.equal(await copy.locator('a[href="' + url + '"]').count(), 0);
          const story = layout.locator('.design-' + design.family + '-link');
          assert.equal(await story.getAttribute('href'), url);
          assert.equal(await story.textContent(), 'bbc.com ↗');
          if (design.family === 'poster') assert.equal(await layout.locator('.design-poster-word').textContent(), 'kaput.');
          if (design.family === 'clipping') {
            assert.equal(await layout.locator('.design-clipping-stamp').textContent(), 'officially kaput');
            if (!missingImage) {
              assert.equal(await image.evaluate(node => getComputedStyle(node).objectFit), 'contain');
              assert.ok(await image.evaluate(node => parseFloat(getComputedStyle(node.parentElement).paddingTop)) > 0);
            }
          }
          if (design.family === 'editorial') {
            assert.equal(await layout.locator('.design-editorial-kicker').textContent(), 'World · bbc.com');
            assert.equal(await layout.locator('.design-editorial-headline').textContent(), title);
            assert.equal(await layout.locator('.design-editorial-byline time').count(), 1);
            const crop = await image.evaluate(node => {
              const box = node.closest('figure').getBoundingClientRect();
              const photo = node.getBoundingClientRect();
              const style = getComputedStyle(node);
              return { ratio: box.width / box.height, filled: Math.abs(box.width - photo.width) < 1 &&
                Math.abs(box.height - photo.height) < 1, fit: style.objectFit, position: style.objectPosition };
            });
            assert.ok(Math.abs(crop.ratio - 4 / 5) < .015, JSON.stringify(crop));
            assert.equal(crop.filled, true, JSON.stringify(crop));
            assert.equal(crop.fit, 'cover');
            assert.equal(crop.position, '50% 50%');
            if (!phone && theme === 'light') {
              // A complete edit can contain exactly the words the previous
              // feed preview showed, with a URL ending at that boundary.
              const site = await page.evaluate(async ({ design, title, url }) => {
                const { paintDesignedCard } = await import('/designed-card.mjs');
                const entry = document.createElement('div'), plain = document.createElement('p');
                plain.className = 'message-preview';
                entry.append(plain);
                const item = { id: 'complete-preview-fixture', body: 'Read ' + url, design, preview: true };
                const context = { title, author: 'Fixture author' };
                paintDesignedCard(entry, item, context);
                const frame = entry.querySelector('.designed-card');
                const kicker = () => frame.querySelector('.design-editorial-kicker').textContent;
                const partial = kicker();
                paintDesignedCard(entry, { ...item, preview: false }, context);
                return { partial, complete: kicker(), sameFrame: frame === entry.querySelector('.designed-card') };
              }, { design, title, url });
              assert.deepEqual(site, { partial: 'World', complete: 'World · bbc.com', sameFrame: true });
            }
          }
          await page.evaluate(() => document.fonts.ready);
          const face = { anton: 'Anton', caveat: 'Caveat', fraunces: 'Fraunces' }[design.face];
          assert.equal(await page.evaluate(name => [...document.fonts].some(font =>
            font.family.replace(/"/g, '') === name && font.status === 'loaded'), face), true, 'the design face is loaded');
          if (key === 'poster-markdown') assert.equal(await copy.locator('.md-pre').count(), 1);
          const plain = card.locator(':scope > .message-preview');
          assert.equal(await plain.getAttribute('hidden'), 'until-found');
          assert.equal(await plain.evaluate(async node => (await import('/message-format.mjs')).drawnText(node)), body);
          const legibility = await layout.evaluate(readability);
          assert.equal(legibility.overflow, false, JSON.stringify(legibility));
          assert.equal(legibility.pageOverflow, false, JSON.stringify(legibility));
          assert.ok(legibility.contrast.length > 1);
          assert.ok(legibility.contrast.every(pair => pair.ratio >= 4.5), JSON.stringify(legibility));
          assert.deepEqual(faults, []);
          await layout.screenshot({ path: join(output, [key, width, theme].join('-') + '.png') });
          console.log(JSON.stringify({ family: design.family, key, width, theme,
            lowestContrast: Math.min(...legibility.contrast.map(pair => pair.ratio)) }));
        } finally { await page.close(); }
      }
    } finally { await browser.close(); }
  }
} finally {
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
