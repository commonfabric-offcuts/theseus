import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, only] = process.argv.slice(2);
await mkdir(output, { recursive: true });

async function waitFor(check, label) {
  const deadline = Date.now() + 7000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.fail('Did not see ' + label);
}

for (const scenario of ['desktop', 'staggered', 'catchup', 'reduced', 'hidden', 'phone']) {
  if (only && scenario !== only) continue;
  const phone = scenario === 'phone';
  const browser = await (phone ? webkit : chromium).launch(phone ? {} : { executablePath: process.env.AIM_CHROME });
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
  const { control, exit, errors } = fixtureControl(child);
  const arrive = (word, count = 1, actor = 'agent-a') => control({ method: 'for-you-arrivals-955', word, count, actor });
  const page = await browser.newPage({ viewport: { width: phone ? 390 : 1280, height: 880 },
    hasTouch: phone, bypassCSP: true, reducedMotion: scenario === 'reduced' ? 'reduce' : 'no-preference' });
  const faults = [];
  page.on('pageerror', error => faults.push(error.stack));
  page.setDefaultTimeout(7000);
  try {
    const { origin } = await control({ method: 'ready' });
    const seed = ['desktop', 'staggered', 'reduced', 'hidden'].includes(scenario);
    if (seed) await arrive('Already here');
    await page.addInitScript(() => {
      const original = Element.prototype.animate;
      window.arrivalEffects = [];
      window.arrivalScrollCalls = [];
      for (const method of ['scrollBy', 'scrollTo']) {
        const scroll = window[method];
        window[method] = (...args) => {
          window.arrivalScrollCalls.push({ method, stack: Error().stack });
          return scroll.apply(window, args);
        };
      }
      Element.prototype.animate = function (frames, timing) {
        const effect = original.call(this, frames, timing);
        if (this.parentElement?.classList.contains('for-you-arrival')) {
          const overlay = this.parentElement;
          const entry = { destination: overlay.dataset.destination, frames, timing, scroll: [] };
          window.arrivalEffects.push(entry);
          if (frames[0].transform === 'translateY(-10px)') {
            let tracking = true;
            const feed = document.querySelector('#messages');
            const anchor = [...feed.querySelectorAll('.message-card')].find(card => {
              const box = card.getBoundingClientRect();
              return box.height && box.top >= 50 && box.top < innerHeight;
            });
            const sample = () => {
              const box = feed.getBoundingClientRect();
              entry.scroll.push([scrollY, box.left, box.width, box.height,
                anchor?.isConnected ? anchor.getBoundingClientRect().top : null]);
              if (tracking) requestAnimationFrame(sample);
            };
            sample();
            effect.finished.then(() => { tracking = false; }, () => { tracking = false; });
          }
        } else if (this.matches('.for-you-arrival-count,.for-you-chip-count,.for-you-new-badge')) {
          window.arrivalEffects.push({ frames, timing, counter: this.dataset.arrivalCount ?? this.textContent });
        }
        return effect;
      };
    });
    const firstRead = page.waitForResponse(response => response.ok() && response.url().endsWith('/api/view') &&
      response.request().postDataJSON()?.name === 'for_you');
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    await firstRead;
    const windowPanel = page.locator('.for-you-window');
    const title = windowPanel.locator('.floating-window-name');
    const chip = page.locator(phone ? '#phone-for-you' : '.topic-header-wait');
    const flight = page.locator('.for-you-arrival');
    const tally = title.locator('.for-you-arrival-count');
    const waitForFlights = (number, destination) => waitFor(() => page.evaluate(({ number, destination }) =>
      window.arrivalEffects.filter(effect => effect.destination === destination &&
        effect.frames[0].transform === 'translateY(-10px)').length === number, { number, destination }),
    number + ' flights into the ' + destination);
    const traces = () => page.evaluate(() => window.arrivalEffects);
    if (seed) {
      await title.filter({ hasText: /^For you · 1$/u }).waitFor();
      assert.deepEqual(await traces(), [], 'an existing item on refresh does not animate');
      await windowPanel.locator('.floating-window-title').click();
      await windowPanel.locator('.floating-window-title[aria-expanded=true]').waitFor();
    }
    if (scenario === 'desktop') {
      const focused = await page.evaluate(() => document.activeElement?.className);
      await arrive('New for this window');
      await title.filter({ hasText: /^For you · 2$/u }).waitFor();
      await waitForFlights(1, 'window');
      assert.equal(await tally.getAttribute('data-arrival-count'), ' · 1');
      await waitFor(() => flight.locator('span').first().evaluate(ball =>
        ball.getAnimations().some(animation => animation.currentTime > 240)), 'a falling ball');
      await page.screenshot({ path: join(output, 'desktop-drop.png') });
      await flight.waitFor({ state: 'hidden' });
      assert.equal(await title.textContent(), 'For you · 2');
      assert.equal(await page.evaluate(() => document.activeElement?.className), focused);
      assert.equal(await windowPanel.getAttribute('aria-label'), 'For you · 2');
      assert.equal(await title.getAttribute('title'), null, 'visible header must not repeat in a native tooltip');
      await windowPanel.locator('.floating-window-title').click();
      await arrive('New while folded');
      await waitForFlights(1, 'folded');
      assert.equal(await windowPanel.locator('.for-you-new-badge').textContent(), '1 new');
      await flight.waitFor({ state: 'hidden' });
      const before = (await traces()).length;
      await arrive('My unaddressed post', 1, 'owner');
      await page.locator('.message-card').filter({ hasText: 'My unaddressed post 1?' }).first().waitFor({ state: 'attached' });
      assert.equal((await traces()).length, before);
    } else if (scenario === 'staggered') {
      await arrive('First in a spaced pair');
      await waitForFlights(1, 'window');
      await arrive('Second during the first flight');
      await title.filter({ hasText: /^For you · 3$/u }).waitFor();
      await waitForFlights(2, 'window');
      await flight.waitFor({ state: 'hidden' });
      assert.deepEqual((await traces()).filter(effect => effect.counter !== undefined).map(effect => effect.counter),
        [' · 2', ' · 3']);
    } else if (scenario === 'catchup') {
      const { messages } = await arrive('While closed', 5);
      await chip.and(page.locator('[aria-label="5 for you"]')).waitFor();
      await page.locator('#messages .reply-stack[data-dossier="' + messages.at(-1) + '"]').waitFor({ state: 'attached' });
      assert.equal(await windowPanel.isVisible(), false);
      assert.deepEqual(await traces(), []);
      await chip.click();
      await waitForFlights(3, 'window');
      assert.equal(await tally.getAttribute('data-arrival-count'), ' · 0');
      await flight.waitFor({ state: 'hidden' });
      assert.equal(await title.textContent(), 'For you · 5');
      assert.deepEqual((await traces()).filter(effect => effect.counter !== undefined).map(effect => effect.counter),
        [' · 1', ' · 2', ' · 5']);
    } else if (scenario === 'reduced') {
      await arrive('Reduce movement');
      await waitFor(() => page.evaluate(() => window.arrivalEffects.some(effect => effect.frames[1].filter === 'brightness(1.45)')),
        'the reduced-motion brightness pulse');
      assert.equal(await title.textContent(), 'For you · 2');
      assert.equal(await flight.count(), 0);
      assert.equal((await traces()).length, 1);
    } else if (scenario === 'hidden') {
      const visibility = state => page.evaluate(value => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value });
        document.dispatchEvent(new Event('visibilitychange'));
      }, state);
      await visibility('hidden');
      await arrive('While tab hidden', 4);
      assert.deepEqual(await traces(), []);
      await visibility('visible');
      await waitForFlights(3, 'window');
      await flight.waitFor({ state: 'hidden' });
      assert.equal(await title.textContent(), 'For you · 5');
      assert.equal((await traces()).filter(effect => effect.frames[0].transform === 'translateY(-10px)').length, 3);
    } else {
      await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
      await arrive('For the phone');
      await chip.and(page.locator('[aria-label="For you · 1"]')).waitFor();
      await waitForFlights(1, 'chip');
      await flight.waitFor({ state: 'hidden' });
      await chip.tap();
      await page.locator('#for-you-sheet[open]').waitFor();
      await waitForFlights(1, 'sheet');
      await flight.waitFor({ state: 'hidden' });
      await page.locator('#for-you-sheet-title').filter({ hasText: /^For you · 1$/u }).waitFor();
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'for-you-sheet-title');
    }
    const evidence = await traces();
    for (const effect of evidence.filter(effect => effect.scroll?.length)) {
      assert.equal(new Set(effect.scroll.map(sample => JSON.stringify(sample.slice(1, 3)))).size, 1,
        'the drop leaves the feed column in place');
      for (let index = 1; index < effect.scroll.length; index++) {
        const [y, , , height, top] = effect.scroll[index];
        const [oldY, , , oldHeight, oldTop] = effect.scroll[index - 1];
        if (y !== oldY && top !== null && oldTop !== null) {
          assert.ok(height !== oldHeight || Math.abs(top - oldTop) <= 1, 'the drop does not scroll a steady feed');
        }
      }
      assert.equal(effect.timing.duration, 450);
    }
    assert.deepEqual(faults, []);
    await writeFile(join(output, scenario + '.json'), JSON.stringify(evidence, null, 2));
    console.log(scenario + ' passed');
  } catch (error) {
    const entries = await page.evaluate(() => ({
      effects: window.arrivalEffects,
      shown: document.querySelector('.for-you-window')?.getAttribute('aria-label'),
      sheet: document.querySelector('#for-you-sheet-title')?.textContent,
      overlay: document.querySelector('.for-you-arrival')?.outerHTML,
      scrollCalls: window.arrivalScrollCalls,
    }));
    await writeFile(join(output, scenario + '-failure.json'), JSON.stringify({ ...entries, faults }, null, 2));
    await page.screenshot({ path: join(output, scenario + '-failure.png') });
    throw error;
  } finally {
    await browser.close();
    child.stdin.end();
    assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  }
}
