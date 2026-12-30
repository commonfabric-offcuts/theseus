import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { seedAsk, seedMessage } from './posting_seed.mjs';

const [output, engine = 'chromium', side = 'src'] = process.argv.slice(2);
assert.ok(['chromium', 'webkit'].includes(engine));
assert.ok(['src', 'control', 'fallback'].includes(side));
const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const browser = await (engine === 'webkit' ? webkit.launch() : chromium.launch({ executablePath: process.env.AIM_CHROME }));
try {
  if (output) await mkdir(output, { recursive: true });
  for (const width of [375, 390]) for (const look of ['paper', 'black']) {
    const label = width + '-' + look;
    const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
    const { control, exit, errors } = fixtureControl(fixture);
    const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: true,
      colorScheme: look === 'paper' ? 'light' : 'dark' });
    page.setDefaultTimeout(10000);
    const faults = [];
    page.on('pageerror', error => faults.push(error.message));
    try {
      const { origin, actor, agent } = await control({ method: 'ready' });
      const topic_id = 'workshop';
      await control({ method: 'navigation_topics', topics: [{ id: topic_id, participants: [agent],
        title: 'Preparing the winter workshop and arranging supplies for the community garden' }] });
      let serial = 0;
      const next = () => ({ operation_id: 'workshop-' + ++serial, topic_id });
      const post = async (body, sender = agent, reply_to) => {
        const receipt = await seedMessage(control, { method: 'agent_message', ...next(), whole_topic: true, sender, body,
          post_args: sender === agent ? { intent: 'tell', addressees: [actor], reply_to } : {} });
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
        return receipt.result.message_id;
      };
      const lower = await post('Delivery times for equipment', 'person');
      await post('Supplies for the workshop.\n\n' + 'Plan the seating and reserve space for supplies.\n\n'.repeat(40), 'person');
      for (const body of ['Which room should we use?', 'Which room needs a projector?']) {
        const asked = await seedAsk(control, { ...next(), sender: agent, body }, actor, ['North', 'South']);
        assert.equal(asked.status, 'committed', JSON.stringify(asked));
      }
      await page.addInitScript(({ theme, fallback }) => {
        localStorage.setItem('theseus-look', theme);
        if (fallback) {
          // Exercise the old-engine measurement path on both current engines.
          const supports = CSS.supports.bind(CSS);
          CSS.supports = (...args) => args[0] !== 'top: anchor(bottom)' && supports(...args);
        }
        // Keep the offer until activation, independent of passive read receipts.
        document.hasFocus = () => false;
      }, { theme: look, fallback: side === 'fallback' });
      await page.goto(origin + '/?topic=' + topic_id);
      await page.locator('body[data-ready=true]').waitFor();
      const chip = page.locator('#phone-for-you'), above = page.locator('.new-above');
      const sheet = page.locator('#for-you-sheet');
      await chip.waitFor();
      await page.locator('#feed-wheelhouse .wh-depth').waitFor();
      await page.locator('[data-stack="' + lower + '"]').first().waitFor();
      const top = async () => {
        await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
        await page.locator('.topic-header-bar[data-phone]:not([data-pinned])').waitFor();
      };
      const snapshot = () => page.evaluate(() => {
        const box = selector => document.querySelector(selector).getBoundingClientRect().toJSON();
        const chip = box('#phone-for-you'), pill = box('.new-above'), column = box('#messages');
        const centre = document.elementFromPoint(chip.x + chip.width / 2, chip.y + chip.height / 2);
        const button = document.querySelector('.new-above');
        const covered = [...document.querySelectorAll('#main :is(button, a[href], [role="button"])')]
          .filter(node => node !== button && getComputedStyle(node).visibility === 'visible' &&
            [...node.getClientRects()].some(r => r.width && r.height && r.left < pill.right && r.right > pill.left &&
              r.top < pill.bottom && r.bottom > pill.top))
          .map(node => node.id || node.textContent.trim().slice(0, 60));
        return { chip, pill, bar: box('.topic-header-bar'), columnCentre: column.left + column.width / 2,
          covered, measured: button.style.getPropertyValue('--phone-bar-bottom'),
          intercepted: Boolean(centre?.closest('.new-above')) };
      });
      const checkHits = async () => {
        for (const target of [chip, above]) assert.ok(await target.evaluate(node => {
          const { left, right, top, bottom, width, height } = node.getBoundingClientRect();
          const x = left + width / 2, y = top + height / 2;
          return height >= 44 && width >= 44 && [[x, y], [x, top + 3], [x, bottom - 3], [left + 3, y], [right - 3, y]]
            .every(([px, py]) => node.contains(document.elementFromPoint(px, py)));
        }), 'Unobstructed touch target ' + target);
      };
      const checkMotion = async () => {
        const samples = await page.evaluate(async () => {
          const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
          const bar = document.querySelector('.topic-header-bar');
          const button = document.querySelector('.new-above');
          const chip = document.querySelector('#phone-for-you');
          const samples = [];
          const start = bar.getBoundingClientRect().top;
          for (const y of [24, 72, start - 8, start + 5, start + 140, start - 4, 38, 0]) {
            scrollTo({ top: y, behavior: 'instant' });
            await frame();
            const inMotion = button.getBoundingClientRect().top >= chip.getBoundingClientRect().bottom;
            await frame();
            const pill = button.getBoundingClientRect();
            samples.push({ y: scrollY, top: pill.top, gap: pill.top - bar.getBoundingClientRect().bottom,
              clear: inMotion && chip.getBoundingClientRect().bottom <= pill.top });
          }
          return samples;
        });
        assert.ok(samples.every(s => s.clear && Math.abs(s.gap - 8) <= 1), JSON.stringify(samples));
      };
      const activate = async (id, position) => {
        await chip.tap({ position });
        await sheet.waitFor();
        await page.keyboard.press('Escape');
        await sheet.waitFor({ state: 'hidden' });
        await above.tap();
        await page.waitForFunction(id => document.activeElement?.closest('[data-id]')?.dataset.id === id, id);
        await above.waitFor({ state: 'hidden' });
      };
      for (let i = 0; i < 2; i++) {
        await top();
        const id = await post('A new workshop update ' + (i + 1));
        await above.waitFor();
        await top();
        if (output && !i) await page.screenshot({ path: join(output, label + '.png') });
        const sample = await snapshot();
        const { pill, bar, chip: target } = sample;
        console.log(JSON.stringify({ engine, label, i, sample }));
        assert.ok(Math.abs(pill.left + pill.width / 2 - sample.columnCentre) <= 1);
        if (side === 'control') {
          // The old pill takes the centre. Use the exposed edge to reach the dock comparison.
          assert.ok(sample.intercepted && pill.bottom > target.top, 'Reproduce the covered chip');
          await activate(id, { x: target.width / 2, y: target.height - 5 });
        } else {
          assert.ok(Math.abs(pill.top - bar.bottom - 8) <= 1, 'Keep eight pixels below the header');
          assert.deepEqual(sample.covered, [], 'Clear the chip, tabs and all underlying links and buttons');
          assert.equal(sample.measured, side === 'fallback' ? bar.bottom + 'px' : '');
          await checkHits();
          if (!i) await checkMotion();
          await activate(id);
        }
      }
      await top();
      await post('We have the tools.', agent, lower);
      const below = page.locator('.new-below');
      await below.waitFor();
      for (let i = 0; i < 2; i++) {
        await top();
        const id = await post('An update on seating ' + (i + 1));
        await page.locator('#main[data-arrivals-docked] > .new-above').waitFor();
        if (output && !i) await page.screenshot({ path: join(output, label + '-dock.png') });
        const a = await above.boundingBox(), b = await below.boundingBox();
        assert.ok(a.y > 422 && Math.abs(a.y - b.y) <= 1 && Math.abs(b.x - a.x - a.width - 8) <= 1);
        await checkHits();
        await activate(id);
        assert.ok(await below.isVisible());
        console.log(JSON.stringify({ engine, label, i, dock: [a, b] }));
      }
      assert.deepEqual(faults, []);
    } catch (error) {
      if (output) await page.screenshot({ path: join(output, label + '-failure.png') });
      console.error(faults, errors().slice(-500));
      throw error;
    } finally {
      await page.close();
      fixture.stdin.end();
      assert.deepEqual(await exit, { code: 0, signal: null }, errors());
    }
  }
} finally {
  await browser.close();
}
