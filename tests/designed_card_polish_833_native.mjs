import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const chrome = process.env.AIM_CHROME_FOR_TESTING;
const [output] = process.argv.slice(2);
assert.ok(output && chrome);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const article = 'https://www.bbc.com/news';
const words = 'A short note.\n\n' + article;
const palette = { ground: '#f5f0e4', ink: '#282225', accent: '#8b2e3f' };

async function checkDial(dial, file) {
  const results = [];
  for (const [key, value] of [['Home', '0'], ['End', '2']]) {
    await dial.press(key);
    assert.equal(await dial.inputValue(), value);
    const shot = await dial.screenshot({ path: file + '-' + value + '.png', scale: 'css', timeout: 7000 });
    results.push(await dial.evaluate(async (input, image) => {
      const bitmap = new Image();
      bitmap.src = 'data:image/png;base64,' + image;
      await bitmap.decode();
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const painter = canvas.getContext('2d');
      painter.drawImage(bitmap, 0, 0);
      const { data } = painter.getImageData(0, 0, bitmap.width, bitmap.height);
      const sample = document.createElement('span');
      input.after(sample);
      const style = getComputedStyle(input);
      const rgb = property => {
        sample.style.color = style.getPropertyValue(property).trim();
        painter.fillStyle = getComputedStyle(sample).color;
        painter.fillRect(0, 0, 1, 1);
        return [...painter.getImageData(0, 0, 1, 1).data].slice(0, 3);
      };
      const ticks = [0, 0, 0], mark = rgb('--muted'), track = rgb('--dial-line'), paper = rgb('--paper');
      sample.remove();
      const luminance = colors => colors.reduce((sum, color, index) => {
        const level = color / 255;
        return sum + [.2126, .7152, .0722][index] * (level <= .04045 ? level / 12.92 : ((level + .055) / 1.055) ** 2.4);
      }, 0);
      const shades = [luminance(track), luminance(paper)];
      const contrast = (Math.max(...shades) + .05) / (Math.min(...shades) + .05);
      const centers = [7, bitmap.width / 2, bitmap.width - 7];
      const matches = (index, color) => color.every((value, offset) => Math.abs(data[index + offset] - value) <= 3);
      let trackPixels = 0;
      for (let index = 0; index < data.length; index += 4) {
        if (matches(index, track)) trackPixels++;
        if (matches(index, mark)) {
          const column = index / 4 % bitmap.width;
          centers.forEach((center, stop) => { if (Math.abs(column - center) <= 3) ticks[stop]++; });
        }
      }
      return { ticks, trackPixels, contrast };
    }, shot.toString('base64')));
  }
  assert.ok(results.every(({ trackPixels, contrast }) => trackPixels > 40 && contrast >= 3), JSON.stringify(results));
  assert.ok(results[1].ticks[0] >= 6 && results[0].ticks[1] >= 6 && results[0].ticks[2] >= 6, JSON.stringify(results));
}

async function familyLinks(page, width) {
  return page.evaluate(async ({ article, palette, width }) => {
    const { cardDesignFamilies, paintDesignedCard } = await import('/designed-card.mjs');
    const root = document.createElement('section');
    Object.assign(root.style, { position: 'fixed', left: '-10000px', width: width + 'px' });
    document.body.append(root);
    try {
      const long = 'An extended saved article title '.repeat(12).trim();
      const inline = 'https://example.com/' + 'newsletter'.repeat(45);
      const body = `Read ${inline} for the details.\n\n${article}\n\n[${long}](https://example.org/story)`;
      const height = element => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return range.getBoundingClientRect().height;
      };
      return cardDesignFamilies().map(({ family, faces }) => {
        const host = document.createElement('article');
        host.className = 'design-picker-art';
        const prose = document.createElement('div');
        prose.className = 'message-preview';
        host.append(prose);
        root.append(host);
        const design = { family, face: faces[0], palette, crop: 'whole', loudness: 1, seed: 8 };
        paintDesignedCard(host, { id: 'case-' + family, body, design, attachments: [] },
          { title: 'Story link', author: 'Fixture author' });
        const [short, saved] = host.querySelectorAll('.design-story-link');
        const raw = host.querySelector(`a[href="${inline}"]`);
        const oneLine = element => height(element) <= Number.parseFloat(getComputedStyle(element).lineHeight) + 1;
        return { family, short: short.textContent, shortLine: oneLine(short),
          longClipped: saved.textContent === long && saved.scrollWidth > saved.clientWidth &&
            oneLine(saved) && getComputedStyle(saved).textOverflow === 'ellipsis',
          inlineWraps: !oneLine(raw) && getComputedStyle(raw).whiteSpace !== 'nowrap' };
      });
    } finally { root.remove(); }
  }, { article, palette, width });
}

try {
  const { origin } = await control({ method: 'ready' });
  let register = true;
  for (const [engine, browserType] of [['chrome', chromium], ['webkit', webkit]]) {
    const browser = await browserType.launch({ timeout: 25000, ...(engine === 'chrome' ? { executablePath: chrome } : {}) });
    try {
      for (const width of [1280, 390]) {
        const phone = width === 390, label = engine + '-' + width, topic = 'polish833-' + label;
        await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Designed card polish fixture' }] });
        const recipient = await control({ method: 'emoji_reactor', topic_id: topic, register });
        register = false;
        const sent = await control({ method: 'agent_message', sender: 'person', operation_id: topic + '-editorial',
          topic_id: topic, whole_topic: true, body: words, post_args: { addressees: [recipient], intent: 'tell',
            design: { family: 'editorial', face: 'fraunces', palette, crop: 'whole', loudness: 1, seed: 4 } } });
        assert.equal(sent.status, 'committed', JSON.stringify(sent));
        const page = await browser.newPage({ viewport: { width, height: 900 }, isMobile: phone, hasTouch: phone });
        try {
          page.setDefaultTimeout(9000);
          await page.goto(origin + '/?topic=' + topic);
          await page.locator('body[data-ready=true]').waitFor();
          const card = page.locator(`#messages .message-card[data-id="${sent.result.message_id}"]`);
          const editorial = card.locator('.design-editorial');
          await editorial.waitFor();
          const copy = await editorial.evaluate(element => {
            const feature = element.querySelector('.design-editorial-feature').getBoundingClientRect();
            const words = element.querySelector('.design-family-copy').getBoundingClientRect();
            const link = element.querySelector('.design-editorial-link');
            const text = document.createRange();
            text.selectNodeContents(link);
            return { full: Math.abs(words.width - feature.width) < 1, clear: link.getBoundingClientRect().top >= words.bottom,
              oneLine: text.getBoundingClientRect().height <= parseFloat(getComputedStyle(link).lineHeight) + 1,
              label: link.textContent };
          });
          assert.deepEqual(copy, { full: true, clear: true, oneLine: true, label: 'bbc.com ↗' });
          await editorial.screenshot({ path: join(output, label + '-editorial.png'), timeout: 7000 });
          const families = await familyLinks(page, phone ? 330 : 460);
          assert.equal(families.length, 8);
          for (const result of families) {
            assert.deepEqual(result, { family: result.family, short: 'bbc.com ↗', shortLine: true,
              longClipped: true, inlineWraps: true });
          }

          const press = locator => phone ? locator.tap() : locator.click();
          if (phone) await card.click({ button: 'right', position: { x: 24, y: 18 } });
          else {
            await card.hover({ position: { x: 24, y: 18 } });
            await page.getByRole('button', { name: 'More for this message', exact: true }).click();
          }
          await press(page.getByRole('menuitem', { name: 'Redesign…', exact: true }));
          const redesign = page.getByRole('dialog', { name: 'Redesign this card' });
          await checkDial(redesign.getByRole('slider', { name: 'Design loudness' }), join(output, label + '-redesign'));
          await press(redesign.getByRole('button', { name: 'Cancel', exact: true }));
          await redesign.waitFor({ state: 'detached' });

          await page.locator('#new-message').click();
          const sheet = page.locator('#new-message-sheet');
          await sheet.locator('#inline-writing-body').fill(words);
          await sheet.locator('#inline-who-chip').click();
          const naming = sheet.locator('#inline-recipient-open');
          const narrow = await naming.isVisible();
          if (narrow) await naming.click();
          await sheet.locator(`#inline-recipient-chips button[data-name="${recipient}"]`).click();
          if (narrow) await sheet.locator('#inline-recipient-done').click();
          const done = sheet.locator('#inline-who-done');
          if (await done.isVisible()) await done.click();
          const pencilDial = sheet.getByRole('slider', { name: 'Design loudness' });
          await checkDial(pencilDial, join(output, label + '-pencil'));
          if (engine === 'chrome' && !phone) {
            await page.emulateMedia({ forcedColors: 'active' });
            assert.notEqual(await pencilDial.evaluate(input => getComputedStyle(input).appearance), 'none');
            await page.emulateMedia({ forcedColors: 'none' });
          }
          console.log(JSON.stringify({ engine, width, editorial: copy, families: families.length, bothDials: true }));
        } finally { await page.close(); }
      }
    } finally { await browser.close(); }
  }
} finally {
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
