import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { DONE_GAP } from '../web/message-fold-swipe.mjs';

const [output, ...modes] = process.argv.slice(2);
const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const engine = process.env.AIM_SWIPE_ENGINE === 'webkit' ? webkit : chromium;
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
let browser, page;

const rowSelector = id => `#things button[data-open-dossier="${id}"]`;
const currentSelector = '#things button[data-open-dossier][aria-current=true]';
const feedSelector = id => `#messages > .reply-stack[data-dossier="${id}"]`;
const activeDossier = page => page.evaluate(() => document.activeElement?.closest('.reply-stack')?.dataset.dossier ?? null);

try {
  const { origin, actor } = await control({ method: 'ready' });
  browser = await engine.launch(engine === chromium ? { executablePath: process.env.AIM_CHROME } : {});
  for (const mode of modes.length ? modes : ['light', 'dark', 'interrupted', 'rapid', 'scroll', 'closed', 'phone', 'reduced', 'other-focus',
    'rail-key', 'pointer', 'key', 'timing', 'refused', 'undo-from-feed', 'refused-undo']) {
    const phone = mode === 'phone', closed = mode === 'closed', reduced = mode === 'reduced';
    const topic_id = 'fixture-738-' + mode;
    await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Dossier focus' }] });
    const commit = async (method, operation_id, rest) => {
      const receipt = await control({ method, topic_id, operation_id: topic_id + '-' + operation_id, ...rest });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    };
    const ids = [];
    for (let index = 0; index < (mode === 'scroll' ? 24 : 4); index++) {
      const { message_id } = await commit('agent_message', 'post-' + index, {
        // Standalone agent posts share a Notices row. Each swipe needs its own Dock row.
        sender: 'person', source: 'topic', read: true,
        divergence_reason: 'Separate dossiers exercise focus ownership.', body: 'Dossier notes ' + index,
      });
      await commit('stack_act', 'name-' + index, { sender: actor, kind: 'stack.name', message_id, args: { name: 'Dossier ' + index } });
      ids.push(message_id);
    }
    const first = mode === 'scroll' ? ids.at(-4) : ids[1], second = mode === 'scroll' ? ids.at(-3) : ids[2];
    for (const [index, message_id] of [first, second].entries()) {
      await commit('stack_act', 'star-' + index, { sender: actor, kind: 'message.star', message_id, args: { starred: true } });
    }
    const context = await browser.newContext({ viewport: { width: phone ? 390 : 1280, height: phone ? 844 : 910 },
      hasTouch: phone, isMobile: phone, colorScheme: mode === 'light' ? 'light' : 'dark',
      reducedMotion: reduced ? 'reduce' : 'no-preference' });
    try {
      if (mode === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      page = await context.newPage();
      page.setDefaultTimeout(8000);
      const pageErrors = [];
      page.on('pageerror', error => pageErrors.push(error.message));
      await page.goto(origin + '/?topic=' + topic_id);
      await page.locator('body[data-ready=true]').waitFor();
      const row = id => page.locator(rowSelector(id));
      const current = () => page.locator(currentSelector).evaluateAll(rows => rows.map(node => node.dataset.openDossier));
      const focused = () => page.evaluate(() => document.activeElement?.dataset.openDossier ?? null);
      const title = id => page.locator(feedSelector(id) + ' .stack-head-card > .stack-head');
      if (!phone) await row(first).waitFor();
      if (closed) {
        await row(first).locator('xpath=ancestor::details').locator(':scope > summary').click();
        await row(first).waitFor({ state: 'hidden' });
      }
      await page.evaluate(({ selector, hold }) => {
        globalThis.swipe738 = [];
        globalThis.swipe738Animation = null;
        const animate = Element.prototype.animate;
        Element.prototype.animate = function (frames, options) {
          const motion = animate.call(this, frames, options);
          if (this.matches('.shelf-ghost') && options.duration === 440) {
            swipe738.push({ current: [...document.querySelectorAll(selector)].map(row => row.dataset.openDossier),
              focused: document.activeElement?.dataset.openDossier ?? null, pageY: scrollY,
              earlierFlights: document.querySelectorAll('.shelf-ghost').length - 1 });
            if (hold && !swipe738Animation) { motion.pause(); swipe738Animation = motion; }
          }
          return motion;
        };
      }, { selector: currentSelector, hold: ['timing', 'rapid', 'undo-from-feed'].includes(mode) });
      const aside = (id, below) => page.waitForResponse(response => {
        const request = response.request();
        if (!request.url().endsWith('/api/command')) return false;
        const command = request.postDataJSON();
        return command?.kind === 'stack.aside' && command.target.message_id === id && (command.args.through !== null) === below;
      });
      async function swipe(id, expected = 'committed') {
        await title(id).scrollIntoViewIfNeeded();
        const box = await title(id).boundingBox();
        const x = Math.round(box.x + (phone ? 20 : Math.min(123, box.width * .7)));
        const y = Math.round(box.y + (phone ? 12 : box.height * .65));
        const saved = aside(id, true);
        if (phone) {
          const input = await context.newCDPSession(page);
          for (const [type, dx] of [['touchStart', 0], ['touchMove', 26], ['touchMove', 63], ['touchMove', 100], ['touchEnd', 0]]) {
            await input.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: x + dx, y }] });
          }
          await input.detach();
        } else {
          await page.mouse.move(x, y);
          if (id === first && mode === 'other-focus') {
            await title(second).locator('.stack-name').evaluate(node => node.focus({ preventScroll: true }));
            assert.equal(await activeDossier(page), second);
          }
          if (id === second && mode === 'rail-key') {
            await row(first).evaluate(node => node.focus({ preventScroll: true }));
            assert.equal(await focused(), first);
          }
          await page.mouse.wheel(-100, 0);
        }
        const result = await (await saved).json();
        assert.equal(result.status, expected, JSON.stringify(result));
        return result;
      }
      const waitFocus = id => page.waitForFunction(selector => document.activeElement === document.querySelector(selector), rowSelector(id));
      await title(mode === 'other-focus' ? second : first).locator('.stack-name').focus();
      await title(first).scrollIntoViewIfNeeded();
      const pageY = await page.evaluate(() => scrollY);
      if (mode === 'scroll') {
        await page.addStyleTag({ content: '#things::after { content: ""; display: block; height: 140vh; flex: none; }' });
        await row(first).evaluate(el => {
          const port = el.closest('.open-dossiers-list'), rail = port.closest('#things');
          port.scrollTop = port.scrollHeight;
          rail.scrollTop = rail.scrollHeight;
          const box = el.getBoundingClientRect(), viewport = port.getBoundingClientRect();
          if (box.top >= viewport.top || viewport.bottom >= rail.getBoundingClientRect().top) {
            throw Error('Both rail scrollports should clip the target before the swipe.');
          }
        });
      }
      if (mode === 'refused') {
        await page.route('**/api/command', async route => {
          const request = route.request().postDataJSON();
          if (request?.kind === 'stack.aside' && request.target.message_id === first && request.args.through !== null) {
            const target = { sender: actor, kind: 'stack.aside', message_id: first };
            await commit('stack_act', 'other-device-archive', { ...target, args: { through: request.args.through } });
            await commit('stack_act', 'other-device-restore', { ...target, args: { through: null } });
          }
          await route.continue();
        });
      }

      const fallback = await page.evaluate(id => {
        const order = [...document.querySelectorAll('#messages > .reply-stack[data-dossier]')].map(node => node.dataset.dossier);
        const index = order.indexOf(id);
        return order[index + 1] ?? order[index - 1];
      }, first);
      const receipt = await swipe(first, mode === 'refused' ? 'rejected' : 'committed');
      if (closed || phone) {
        assert.equal(await activeDossier(page), fallback, 'the feed still focuses its next dossier when the rail is away');
        assert.equal(await focused(), null);
      } else if (mode === 'interrupted') {
        const compose = page.locator('#inline-writing-body');
        await compose.evaluate(node => node.focus({ preventScroll: true }));
        await page.keyboard.type('Keep this focus');
        await page.locator('.shelf-ghost').waitFor({ state: 'detached' });
        assert.equal(await compose.evaluate(node => node === document.activeElement), true);
        assert.deepEqual(await current(), [first], 'a newer action keeps its focus and the swiped row stays current');
      } else if (mode === 'refused') {
        assert.equal(receipt.error?.code, 'REVISION_CONFLICT');
        await page.locator('.shelf-ghost').waitFor({ state: 'detached' });
        await page.waitForFunction(id => document.activeElement?.closest('.reply-stack')?.dataset.dossier === id, first);
      } else if (mode === 'undo-from-feed') {
        await page.locator('.shelf-ghost').waitFor({ state: 'attached' });
        await title(second).locator('.stack-name').evaluate(node => node.focus({ preventScroll: true }));
        assert.equal(await activeDossier(page), second);
        const undo = aside(first, false);
        await page.keyboard.press('Meta+z');
        assert.equal((await (await undo).json()).status, 'committed');
        await page.waitForFunction(id => document.activeElement?.closest('.reply-stack')?.dataset.dossier === id, first);
        assert.equal(await page.locator('.shelf-ghost').count(), 0, 'confirmed Undo stops the departing flight');
      } else if (mode === 'rail-key') {
        await waitFocus(first);
        await page.waitForTimeout(DONE_GAP + 15);
        await swipe(second);
        await page.keyboard.press('ArrowDown');
        const next = await focused();
        assert.ok(next && next !== second && next !== first, 'the new rail focus is a different row');
        await page.locator('.shelf-ghost').waitFor({ state: 'detached' });
        assert.equal(await focused(), next);
        assert.deepEqual(await current(), [second]);
      } else if (mode === 'pointer' || mode === 'key') {
        const selected = await focused();
        if (mode === 'pointer') {
          await page.mouse.move(100, 10);
          await page.mouse.down();
        } else await page.keyboard.press('Shift');
        await page.locator('.shelf-ghost').waitFor({ state: 'detached' });
        assert.equal(await focused(), selected, 'a press or key alone supersedes the automatic focus');
        assert.deepEqual(await current(), [first]);
        if (mode === 'pointer') await page.mouse.up();
      } else if (mode === 'rapid') {
        // The first flight is paused while the next independent swipe starts.
        await page.waitForTimeout(DONE_GAP + 15);
        await page.locator('.shelf-ghost').waitFor({ state: 'attached' });
        await swipe(second);
        await waitFocus(second);
        await page.evaluate(() => swipe738Animation.finish());
        await page.locator('.shelf-ghost').waitFor({ state: 'detached' });
        assert.equal(await focused(), second, 'the older landing cannot take the second row’s focus');
        assert.deepEqual(await current(), [second]);
      } else {
        if (mode === 'timing') {
          await page.waitForTimeout(460);
          assert.notEqual(await focused(), first, 'focus waits for the actual flight, including while its animation is paused');
          await page.evaluate(() => swipe738Animation.finish());
        }
        await waitFocus(first);
        assert.deepEqual(await current(), [first]);
        assert.equal(await row(first).evaluate(node => getComputedStyle(node).outlineStyle), 'solid', 'the rail focus ring is visible');
        assert.equal(await page.evaluate(() => scrollY), pageY, 'focusing the rail row leaves page scroll alone');
        if (mode === 'scroll') assert.equal(await row(first).evaluate(el => {
          const box = el.getBoundingClientRect(), port = el.closest('.open-dossiers-list').getBoundingClientRect();
          const rail = el.closest('#things').getBoundingClientRect();
          return box.top >= Math.max(port.top, rail.top) - 1 && box.bottom <= Math.min(port.bottom, rail.bottom) + 1;
        }), true, 'both rail scrollports show the row');
        if (mode === 'refused-undo') {
          await page.route('**/api/command', async route => {
            const request = route.request().postDataJSON();
            if (request?.kind === 'stack.aside' && request.target.message_id === first && request.args.through === null) {
              const target = { sender: actor, kind: 'stack.aside', message_id: first };
              await commit('stack_act', 'other-device-restore', { ...target, args: { through: null } });
              await commit('stack_act', 'other-device-archive', { ...target, args: { through: receipt.result.through, keep: true } });
            }
            await route.continue();
          });
          const undo = aside(first, false);
          await page.keyboard.press('Meta+z');
          const result = await (await undo).json();
          assert.equal(result.status, 'rejected', JSON.stringify(result));
          assert.equal(result.error?.code, 'REVISION_CONFLICT');
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          assert.equal(await focused(), first, 'a refused Undo keeps focus on the rail row');
          assert.deepEqual(await current(), [first]);
        } else if (mode === 'light') {
          await page.screenshot({ path: join(output, 'focused-row.png') });
          await page.keyboard.press('ArrowDown');
          const next = await focused();
          assert.ok(next && next !== first, 'Down moves from the swiped row within Open dossiers');
          await page.keyboard.press('ArrowUp');
          await waitFocus(first);
          const undo = aside(first, false);
          await page.keyboard.press('Meta+z');
          assert.equal((await (await undo).json()).status, 'committed');
          await page.waitForFunction(id => document.activeElement?.closest('.reply-stack')?.dataset.dossier === id, first);
        }
      }
      const trace = await page.evaluate(() => swipe738);
      if (!closed && !phone && !reduced) {
        const repeated = mode === 'rapid' || mode === 'rail-key';
        assert.deepEqual(trace.map(shot => shot.current), repeated ? [[first], [second]] : [[first]], 'the row is current before the flight moves');
        if (mode === 'rapid') assert.equal(trace[1].earlierFlights, 1, 'the second swipe supersedes a still-running first flight');
        for (const shot of trace) assert.notEqual(shot.focused, shot.current[0], 'focus waits until the flight lands');
      }
      assert.deepEqual(pageErrors, []);
      results.push({ mode, first, second, passed: true, trace, current: await current(), focus: await focused() });
    } catch (error) {
      await page.screenshot({ path: join(output, mode + '-failure.png') }).catch(() => {});
      const state = await page.evaluate(selector => ({
        current: [...document.querySelectorAll(selector)].map(row => row.dataset.openDossier),
        focus: document.activeElement?.outerHTML.slice(0, 360), trace: globalThis.swipe738,
      }), currentSelector).catch(() => null);
      results.push({ mode, state });
      throw error;
    } finally { await context.close(); }
  }
} catch (error) {
  await page?.screenshot({ path: join(output, 'failure.png') }).catch(() => {});
  results.push({ passed: false, error: error.stack });
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(join(output, 'report.json'), JSON.stringify({ results, fixtureExit, errors: errors() }, null, 2));
  assert.deepEqual(fixtureExit, { code: 0, signal: null });
}
