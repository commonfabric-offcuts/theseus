import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const engine = process.env.AIM_ENGINE ?? 'chromium';
const { [engine]: browserType } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const output = process.argv[2];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--wiki-research-home-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const original = 'Early surveys point to restored tidal flow.';
const headline = 'Dr. Ortiz confirms the inlet reopened after the spring survey.';
const details = 'The U.S. survey recorded new shoots. The returning tides improved the flow.';
const full = headline + ' ' + details + ' The harbor office will publish a longer survey next year when the second team returns.';
let browser;

try {
  const { origin } = await control({ method: 'ready' });
  const { wiki } = await control({ method: 'wiki_research_home_setup' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const update = async (version, words, disputed = false) => {
    const result = await control({ method: 'wiki_research_home_answer', wiki, version, words, disputed });
    assert.equal(result.status, 'committed', JSON.stringify(result));
  };
  for (const width of [1280, 390, 320]) {
    for (const look of ['black', 'paper']) {
      for (const colorScheme of ['dark', 'light']) {
        const touch = width < 600;
        const activate = control => touch ? control.tap() : control.click();
        const context = await browser.newContext({
          viewport: { width, height: 900 }, colorScheme, reducedMotion: 'reduce', isMobile: touch, hasTouch: touch,
        });
        const page = await context.newPage();
        const heldPress = width === 1280 && look === 'black' && colorScheme === 'dark';
        page.setDefaultTimeout(12000);
        const errors = [];
        const reads = [];
        page.on('pageerror', error => errors.push(error.message));
        page.on('request', request => {
          if (new URL(request.url()).pathname === '/api/view') reads.push(request.postDataJSON().name);
        });
        await page.addInitScript(theme => localStorage.setItem('theseus-look', theme), look);
        if (heldPress) {
          await page.addInitScript(() => {
            const now = Date.now.bind(Date);
            Date.now = () => now() - 60000;
          });
        }
        await page.goto(origin + '/?topic=t1');
        await page.locator('body[data-ready=true]').waitFor();
        await page.getByRole('tab', { name: /^Knowledge/ }).click();
        assert.ok(!reads.includes('knowledge_research'));
        await page.getByRole('button', { name: 'Tidal ecology Learns' }).click();
        const opening = page.locator('.research-home-opening');
        const lead = opening.getByRole('button', { name: headline, exact: true });
        if (heldPress) {
          const first = opening.getByRole('button', { name: original, exact: true });
          await first.scrollIntoViewIfNeeded();
          const box = await first.boundingBox();
          const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
          const nextRead = page.waitForResponse(async response => {
            if (new URL(response.url()).pathname !== '/api/view' ||
                response.request().postDataJSON().name !== 'knowledge_research') return false;
            const data = await response.json().catch(() => ({}));
            return data.opening_question?.answer?.words === full;
          });
          void nextRead.catch(() => {});
          await page.mouse.move(point.x, point.y);
          await page.mouse.down();
          try {
            await update('long', full);
            await nextRead;
            assert.ok(await first.evaluate((control, p) => control.contains(document.elementFromPoint(p.x, p.y)), point));
          } finally {
            await page.mouse.up();
          }
          const heldCard = page.locator('.wiki-fact-card-host[open]');
          await heldCard.getByText(original, { exact: true }).waitFor();
          await heldCard.getByRole('button', { name: 'Close', exact: true }).click();
        }
        await lead.waitFor();
        await opening.getByText('Changed today', { exact: true }).waitFor();
        assert.equal(await opening.locator('.research-home-details').textContent(), details);
        assert.equal(await opening.locator('h2').evaluate(node => getComputedStyle(node).fontSize), touch ? '28px' : '36px');
        const facts = page.getByRole('button', { name: 'All facts and notes on this page ›', exact: true });
        assert.equal(await facts.evaluate(node => getComputedStyle(node).marginBlockStart), '8px');
        const discussion = opening.getByRole('button', { name: 'Discuss Why did the eelgrass return?', exact: true });
        assert.ok(await discussion.evaluate(node => Number(getComputedStyle(node).opacity) >= 0.75));
        const count = await opening.locator('[aria-label^="Source "]').count();
        assert.equal(count, 3);
        assert.equal(await page.locator('.research-home-rows [data-fact-row]').filter({
          has: page.getByRole('button', { name: 'Discuss Why did the eelgrass return?', exact: true }),
        }).count(), 0);
        if (touch) {
          for (const control of [lead, discussion, opening.locator('.wiki-keeper-control')]) {
            const box = await control.boundingBox();
            assert.ok(box.width >= 44 && box.height >= 44, JSON.stringify(box));
          }
          const source = opening.getByRole('link', { name: 'Source 1, Survey 1', exact: true });
          assert.ok((await source.boundingBox()).height >= 44);
        }
        if (heldPress) {
          for (const wide of [1728, 2200]) {
            await page.setViewportSize({ width: wide, height: 900 });
            const column = await page.locator('.wiki-page-body').evaluate(body => {
              const page = body.closest('.wiki-page');
              const baseline = page.getBoundingClientRect().left + parseFloat(getComputedStyle(page).paddingLeft);
              const box = body.getBoundingClientRect();
              return { offset: box.left - baseline, width: box.width };
            });
            assert.ok(Math.abs(column.offset) < 1 && Math.abs(column.width - 610) < 1, JSON.stringify(column));
          }
          await page.setViewportSize({ width, height: 900 });
        }
        const layout = await page.evaluate(viewport => {
          const overflowing = [...document.querySelectorAll('body *')].filter(node => {
            const box = node.getBoundingClientRect();
            return box.width && Math.max(box.right, box.left + node.scrollWidth) > viewport + 1;
          }).slice(0, 12).map(node => [node.tagName, node.id, node.getAttribute('class'), node.scrollWidth,
            getComputedStyle(node).overflowX]);
          return { width: document.documentElement.scrollWidth, client: document.documentElement.clientWidth, innerWidth,
            x: scrollX, overflowing };
        }, width);
        assert.equal(layout.width, width, JSON.stringify(layout));
        const contrasts = await page.locator('.wiki-page-body').evaluate(body => {
          const canvas = Object.assign(document.createElement('canvas'), { width: 1, height: 1 });
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          const pixel = () => [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
          const paint = color => { ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1); };
          const luminance = pixels => pixels.map(value => value / 255)
            .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
            .reduce((sum, value, channel) => sum + value * [0.2126, 0.7152, 0.0722][channel], 0);
          return Object.fromEntries(['.wiki-page-title', '.research-home-headline-button', '.research-home-details',
            '.wiki-keeper-control', '.research-home-meta a', '.research-home-meta .research-home-recent'].map(selector => {
            const node = body.querySelector(selector);
            const parents = [];
            for (let ancestor = node; ancestor; ancestor = ancestor.parentElement) parents.unshift(ancestor);
            ctx.clearRect(0, 0, 1, 1);
            for (const ancestor of parents) paint(getComputedStyle(ancestor).backgroundColor);
            const background = luminance(pixel());
            paint(getComputedStyle(node).color);
            const foreground = luminance(pixel());
            return [selector, (Math.max(background, foreground) + .05) / (Math.min(background, foreground) + .05)];
          }));
        });
        for (const [selector, ratio] of Object.entries(contrasts)) {
          assert.ok(ratio >= 4.5, `${look} ${colorScheme} ${selector} contrast ${ratio}`);
        }
        if ((width === 1280 || width === 390) && colorScheme === 'dark') {
          await page.evaluate(() => document.activeElement.blur());
          await page.screenshot({ path: join(output, `${engine}-${width}-${look}.png`), fullPage: true });
        }
        if (heldPress) await lead.press('Enter');
        else await activate(lead);
        const card = page.locator('.wiki-fact-card-host[open]');
        await card.getByText(full, { exact: true }).waitFor();
        await card.getByRole('button', { name: 'Close', exact: true }).click();
        await activate(opening.locator('.wiki-keeper-control'));
        await page.getByRole('menu', { name: 'Choose Wiki keeper' }).waitFor();
        await page.keyboard.press('Escape');
        assert.deepEqual(errors, []);
        if (width === 320 && look === 'paper' && colorScheme === 'light') {
          const boundary = 'Q'.repeat(160);
          await update('160', boundary);
          await opening.getByRole('button', { name: boundary, exact: true }).waitFor();
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
          await update('161', 'Q'.repeat(161));
          const question = opening.getByRole('heading', { name: 'Why did the eelgrass return?', exact: true });
          await question.waitFor();
          const fullAnswer = opening.locator('.research-home-answer-preview');
          assert.equal(await fullAnswer.textContent(), 'Q'.repeat(161));
          assert.equal(await fullAnswer.evaluate(node => getComputedStyle(node).webkitLineClamp), '5');
          assert.ok(await fullAnswer.evaluate(node => node.scrollHeight > node.clientHeight));
          assert.equal(await opening.getByRole('link', { name: 'Source 1, Survey 1', exact: true }).count(), 1);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
          await activate(fullAnswer);
          await card.getByText('Q'.repeat(161), { exact: true }).waitFor();
          await card.getByRole('button', { name: 'Close', exact: true }).click();
          await update('disputed', undefined, true);
          await opening.getByText('Sources disagree', { exact: true }).waitFor();
          await activate(opening.locator('.wiki-keeper-control'));
          await activate(page.getByRole('menuitemcheckbox', { name: 'No one', exact: true }));
          await page.getByRole('status').filter({ hasText: 'No one researches this wiki now' }).waitFor();
          await opening.getByRole('button', { name: 'Researched by Kiran', exact: true }).waitFor();
        }
        await context.close();
        console.log(`${engine} ${width} ${look} ${colorScheme} passed`);
      }
    }
  }
} finally {
  await browser?.close();
  await control({ method: 'stop' }).catch(() => fixture.stdin.end());
  await exit;
  if (errors()) process.stderr.write(errors());
}
