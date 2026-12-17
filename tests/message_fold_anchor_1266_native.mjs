import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium', only] = process.argv.slice(2);
assert.ok(out, 'pass an evidence directory');
await mkdir(out, { recursive: true });
const { [engine]: browserType } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const observations = [], failures = [];
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const mode of ['feed', 'dossier']) {
    const devices = [
      ['no-preference', 1280], ['reduce', 1280],
      ['no-preference', 1280, 'overlap'], ['no-preference', 1280, 'overlap-at-start'],
    ];
    if (mode === 'feed' && engine === 'chromium') devices.push(['reduce', 390]);
    for (const [reducedMotion, width, scenario] of devices) {
      if (only && !scenario?.startsWith(only)) continue;
      const atStart = scenario === 'overlap-at-start';
      const phone = width === 390;
      const topic = `fold-anchor-${mode}-${reducedMotion}-${width}${scenario ? `-${scenario}` : ''}`;
      const context = await browser.newContext({ viewport: { width, height: atStart ? 1280 : 800 }, reducedMotion, hasTouch: phone, isMobile: phone });
      const page = await context.newPage();
      page.setDefaultTimeout(8_500);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      const press = locator => phone ? locator.tap() : locator.click();
      try {
        const post = async (label, paragraphs, parent) => {
          const body = Array.from({ length: paragraphs }, (_, i) => `${label} paragraph ${i + 1} from the workshop.`).join('\n\n');
          const receipt = await control({ method: 'agent_message', operation_id: `${topic}-${label}`,
            topic_id: topic, source: 'topic', sender: agent, join: true, body,
            ...(parent ? { reply_to: parent, reply_without_quote: 'Add to the workshop record.', addressees: [actor], intent: 'tell' }
              : { divergence_reason: 'Independent workshop dossier.' }) });
          assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
          return receipt.result.message_id;
        };
        await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop notes' }] });
        const root = await post('Opening', atStart ? 1 : 5);
        const middle = await post('Middle', scenario ? 11 : 32, root);
        const last = await post('Last', scenario ? 11 : 60, root);
        await control({ method: 'mark', operation_id: `${topic}-new-replies`,
          message_ids: [middle, last], marked: true });
        await page.goto(`${origin}/?topic=${topic}`);
        await page.locator('body[data-ready=true]').waitFor();
        if (mode === 'dossier') {
          const switchMode = page.getByRole('button', { name: 'One dossier at a time' });
          if (!await switchMode.isVisible()) await press(page.locator('#things-open'));
          await press(switchMode);
          const section = page.locator(`#messages [data-center-dossier][data-dossier="${root}"]:visible`);
          const dock = page.locator(`button[data-open-dossier="${root}"]:visible`);
          await section.or(dock).first().waitFor();
          if (!await section.isVisible()) await press(dock);
          await section.waitFor();
          const closeDock = page.locator('#things-close:visible');
          if (await closeDock.isVisible()) await press(closeDock);
        } else {
          const toggle = page.locator(`#messages [data-stack="${root}"] > .stack-toggle`);
          if (await toggle.getAttribute('data-state') !== 'open') await press(toggle);
          if (await toggle.getAttribute('data-state') === 'folded') await press(toggle);
        }
        const card = id => page.locator(`#messages .message-card[data-id="${id}"]`);
        const header = id => card(id).locator(':scope > .message-fold-header');
        const waitFold = (id, folded) => {
          const saved = page.waitForResponse(response => {
            if (new URL(response.url()).pathname !== '/api/command') return false;
            const command = response.request().postDataJSON();
            return command?.kind === 'message.fold' && command.target.message_id === id && command.args.folded === folded;
          });
          saved.catch(() => {});
          return saved;
        };
        const read = id => card(id).evaluate(node => {
          const visible = node.hidden ? node.parentElement : node;
          const { top, height } = visible.getBoundingClientRect();
          const offset = window.visualViewport?.offsetTop ?? 0;
          const viewTop = offset + (parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0);
          return { top, height, y: scrollY, end: document.scrollingElement.scrollHeight - innerHeight,
            viewTop, viewBottom: offset + (window.visualViewport?.height ?? innerHeight),
            room: document.querySelector('#messages').style.paddingBottom,
            roomAbove: document.querySelector('#messages').style.paddingTop,
            focused: visible.contains(document.activeElement),
            ghost: [...document.querySelectorAll('.fold-ghost')].map(ghost => ghost.getBoundingClientRect().top) };
        });
        const placeAt = (id, top) => card(id).evaluate((node, top) =>
          scrollBy({ top: node.getBoundingClientRect().top - top, behavior: 'instant' }), top);
        const clickHeader = async (id, button) => {
          const { x, y, width, height } = await header(id).boundingBox();
          await page.mouse.click(x + width / 2, y + height / 2, { button });
        };
        if (scenario) {
          // Delay the second receipt so the view can be measured before and
          // after its committed repaint.
          let release;
          const pending = new Promise(resolve => { release = resolve; });
          await page.route('**/api/command', async route => {
            const command = route.request().postDataJSON();
            if (command?.kind === 'message.fold' && command.target.message_id === last) await pending;
            await route.continue();
          });
          let checkpoint = 'setup';
          try {
            if (atStart) await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
            else await placeAt(middle, 100);
            await page.evaluate(id => {
              const find = () => document.querySelector(`#messages .message-card[data-id="${id}"]`);
              function slide(slow = false) {
                const card = find();
                for (let host = card; host; host = host.parentElement) {
                  const motion = host.getAnimations().find(animation => animation.playState === 'running' &&
                    animation.effect.getKeyframes().some(frame => frame.transform?.startsWith('translateY')));
                  if (!motion) continue;
                  const offset = new DOMMatrixReadOnly(getComputedStyle(host).transform).m42;
                  // Keep the real slide running while leaving time to hit its moving header.
                  if (slow && offset > 18 && offset < 110) motion.updatePlaybackRate(.2);
                  return offset;
                }
                return 0;
              }
              window.nextFoldSlide = slide;
              document.addEventListener('click', event => {
                const card = find();
                const byline = event.target.closest('.message-fold-header');
                if (byline?.parentElement === card) window.nextFoldClick = { top: card.getBoundingClientRect().top, slide: slide(), y: scrollY };
              }, { capture: true });
            }, last);
            const first = waitFold(middle, true), second = waitFold(last, true);
            await clickHeader(middle, 'left');
            checkpoint = 'first slide';
            await page.waitForFunction(() => {
              const slide = window.nextFoldSlide(true);
              return slide > 18 && slide < 110;
            });
            checkpoint = 'second native click';
            await clickHeader(last, 'left');
            const before = await page.evaluate(() => window.nextFoldClick);
            assert.ok(before?.slide > 8, `the second native click occurs during the first slide: ${JSON.stringify(before)}`);
            await card(last).locator('.message-folded').waitFor();
            const painted = await read(last);
            checkpoint = 'settled';
            assert.equal((await (await first).json()).status, 'committed');
            await page.locator('.fold-ghost').first().waitFor({ state: 'hidden' });
            await page.waitForFunction(() => window.nextFoldSlide() === 0);
            const settled = await read(last);
            await card(last).evaluate(card => {
              const observer = new MutationObserver(() => { window.foldRepainted = true; observer.disconnect(); });
              observer.observe(card.parentElement, { attributes: true, childList: true, subtree: true });
            });
            release();
            assert.equal((await (await second).json()).status, 'committed');
            checkpoint = 'committed repaint';
            await page.waitForFunction(() => window.foldRepainted);
            checkpoint = 'anchor after motion and repaint';
            const after = await read(last);
            const evidence = { mode, width, reducedMotion, action: scenario, before, painted, settled, after };
            observations.push(evidence);
            if (atStart) {
              assert.equal(before.y, 0, JSON.stringify(evidence));
              assert.ok(parseFloat(after.roomAbove) > 0, JSON.stringify(evidence));
            }
            for (const reading of [painted, settled, after]) {
              assert.ok(Math.abs(reading.top - before.top) <= 1 && reading.focused, JSON.stringify(evidence));
            }
            if (atStart && mode === 'feed') {
              checkpoint = 'top room release';
              // A paint may consume the scroll before the scroll event runs.
              // Measure the row against each wheel distance across both paths.
              await page.mouse.move(width / 2, 300);
              await page.mouse.wheel(0, 5);
              await page.waitForFunction(initial => document.querySelector('#messages').style.paddingTop !== initial, after.roomAbove);
              evidence.partial = await read(last);
              assert.ok(Math.abs(evidence.partial.top - (after.top - 5)) <= 1, JSON.stringify(evidence));
              assert.ok(parseFloat(evidence.partial.roomAbove) > 0, JSON.stringify(evidence));
              evidence.wheel = Math.max(160, Math.ceil(parseFloat(after.roomAbove)) + 30);
              await page.mouse.wheel(0, evidence.wheel);
              await page.waitForFunction(() => !document.querySelector('#messages').style.paddingTop);
              evidence.released = await read(last);
              assert.ok(Math.abs(evidence.released.top - (evidence.partial.top - evidence.wheel)) <= 1, JSON.stringify(evidence));
            }
          } catch (error) {
            throw new Error(`${checkpoint}: ${error.message}`, { cause: error });
          } finally {
            release();
          }
          assert.deepEqual(errors, []);
          continue;
        }
        const touchRight = async id => {
          const cdp = await context.newCDPSession(page), bounds = await card(id).boundingBox();
          const x = Math.round(bounds.x + 42), y = 145;
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
          for (const dx of [35, 70, 105, 140]) {
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx, y }] });
          }
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        };
        const actions = phone ? [[middle, 'touch']] : [
          [middle, 'header'], [middle, 'menu'], ...(mode === 'feed' ? [[middle, 'wheel']] : []),
          [last, 'keyboard-above'], [last, 'keyboard-visible'],
        ];
        for (const [id, action] of actions) {
          try {
            const row = card(id).locator('.message-folded');
            if (await row.isVisible()) {
              const unfolded = waitFold(id, false);
              await card(id).evaluate(node => node.focus({ preventScroll: true }));
              await page.keyboard.press('x');
              await header(id).waitFor();
              assert.equal((await (await unfolded).json()).status, 'committed');
            }
            const keyboard = action.startsWith('keyboard');
            const target = action === 'wheel' || action === 'touch' ? -90 : 205;
            if (keyboard) {
              // Bring in the long endpoint after the middle-card cases.
              await header(id).scrollIntoViewIfNeeded();
              await card(id).getByText('Last paragraph 60 from the workshop.', { exact: true }).waitFor();
              await card(id).evaluate(node => node.focus({ preventScroll: true }));
              // Start a fresh reading gesture before placing the next fold.
              await page.keyboard.press('Shift');
              // Loading the full endpoint can repaint the dossier while it is
              // being positioned. Wait for its lower part to enter the viewport.
              await page.waitForFunction(({ id, action, target }) => {
                const node = document.querySelector(`#messages .message-card[data-id="${id}"]`);
                if (!node) return false;
                const { top, bottom } = node.getBoundingClientRect();
                const end = document.scrollingElement.scrollHeight - innerHeight;
                if (action === 'keyboard-above') {
                  if (top < 0 && bottom > 0 && end - scrollY < innerHeight / 2) return true;
                  scrollTo({ top: Math.min(end, bottom + scrollY - 160), behavior: 'instant' });
                } else {
                  if (Math.abs(top - target) <= 1) return true;
                  scrollBy({ top: top - target, behavior: 'instant' });
                }
                return false;
              }, { id, action, target });
            } else {
              await placeAt(id, target);
              if (action === 'menu') {
                await clickHeader(id, 'right');
                await page.locator('.message-menu-list [data-menu-label="Fold"]').waitFor();
              }
              if (action === 'wheel') {
                const { x, width } = await card(id).boundingBox();
                await page.mouse.move(x + width / 2, 145);
              }
            }
            const before = await read(id);
            if (action === 'keyboard-above') {
              assert.ok(before.end - before.y < page.viewportSize().height / 2, JSON.stringify(before));
              assert.ok(before.top < 0 && before.top + before.height > 0, JSON.stringify(before));
            } else {
              assert.ok(Math.abs(before.top - target) <= 1, JSON.stringify(before));
            }
            const saved = waitFold(id, true);
            if (action === 'header') await clickHeader(id, 'left');
            if (action === 'menu') await page.locator('.message-menu-list [data-menu-label="Fold"]').click();
            if (action === 'wheel') await page.mouse.wheel(-150, 0);
            if (action === 'touch') await touchRight(id);
            if (keyboard) await page.keyboard.press('x');
            await row.waitFor();
            const painted = await read(id);
            assert.equal((await (await saved).json()).status, 'committed');
            await page.evaluate(async () => {
              await Promise.all(document.getAnimations().filter(animation =>
                animation.effect?.target?.classList.contains('fold-ghost')).map(animation => animation.finished.catch(() => {})));
              await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            });
            const after = await read(id);
            const evidence = { mode, width, reducedMotion, action, before, painted, after };
            observations.push(evidence);
            assert.ok(painted.height < before.height, JSON.stringify(evidence));
            for (const reading of [painted, after]) {
              assert.ok(reading.top >= reading.viewTop - 1 &&
                reading.top + reading.height <= reading.viewBottom + 1, JSON.stringify(evidence));
              if (before.top < before.viewTop) {
                assert.equal(reading.room, '', JSON.stringify(evidence));
                assert.equal(reading.roomAbove, '', JSON.stringify(evidence));
                assert.ok(Math.abs(reading.top - reading.viewTop) <= 1 ||
                  Math.abs(reading.y - reading.end) <= 1, JSON.stringify(evidence));
              } else {
                assert.ok(Math.abs(reading.top - before.top) <= 1, JSON.stringify(evidence));
              }
            }
            if (keyboard) assert.ok(painted.focused && after.focused, JSON.stringify(evidence));
            if (reducedMotion === 'reduce') assert.deepEqual(painted.ghost, []);
            else if (action === 'header' || keyboard) {
              assert.equal(painted.ghost.length, 1, JSON.stringify(evidence));
              assert.ok(Math.abs(painted.ghost[0] - before.top) <= 1, JSON.stringify(evidence));
            }
            if (action === 'keyboard-visible' && mode === 'dossier') {
              assert.ok(parseFloat(after.room) > 0, JSON.stringify(evidence));
            }
            if (action === 'keyboard-visible' && after.room) {
              await page.mouse.move(width / 2, 300);
              await page.mouse.wheel(0, -160);
              await page.waitForFunction(() => !document.querySelector('#messages').style.paddingBottom);
            }
          } catch (error) {
            failures.push(`${topic} ${action}: ${error.message}`);
          }
        }
        assert.deepEqual(errors, []);
      } catch (error) {
        failures.push(`${topic}: ${error.message}`);
      } finally {
        await context.close();
      }
    }
  }
} finally {
  if (browser) await browser.close();
  fixture.kill();
  await exit;
  await writeFile(join(out, 'fold-anchor.json'), JSON.stringify({ engine, observations, failures }, null, 2) + '\n');
}
assert.deepEqual(failures, []);
console.log(`${engine}: ${observations.length} fold anchor cases passed`);
