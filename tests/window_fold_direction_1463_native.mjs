import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine, mode = 'candidate', filter = '.'] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, errors, exit } = fixtureControl(fixture);
const screen = { width: 1280, height: 920 };
const near = (actual, expected, reason) => assert.ok(Math.abs(actual - expected) <= 1,
  `${reason}: expected ${expected}, got ${actual}`);
const cases = [];
let browser;
await mkdir(output, { recursive: true });

try {
  const { origin, actor, agent, instance_id: instance } = await control({ method: 'ready' });
  const storageKey = 'theseus-message-windows:' + JSON.stringify([instance, actor]);
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const look of ['black', 'paper']) for (const motion of ['reduce', 'no-preference']) {
    if (mode !== 'candidate' && motion !== 'reduce') continue;
    for (const [position, x, y] of [['top', 40, 0], ['middle', 470, 320], ['bottom', 888, 692],
      ['auto', 470, 400], ['growing', 470, 320], ['near-margin', 470, 320],
      ['legacy-fixed', 470, 320], ['legacy-auto', 470, 320]]) {
      const key = [look, motion, position].join('-'), topic = 'downward-fold-' + key;
      if (!new RegExp(filter).test(key)) continue;
      const auto = position === 'auto', growing = position === 'growing';
      const legacy = position.startsWith('legacy-'), legacyAuto = position === 'legacy-auto';
      if ((legacy || position === 'near-margin') && mode !== 'candidate') continue;
      if ((auto || growing || legacy) && (mode !== 'candidate' || motion !== 'reduce')) continue;
      const frame = { key, phase: 'fixture', failures: [] };
      cases.push(frame);
      await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Floating windows' }] });
      const receipt = await control({ method: 'agent_message', sender: 'person', topic_id: topic,
        operation_id: topic + '-open', whole_topic: true, join: true, read: true,
        post_args: { divergence_reason: 'A separate window for the placement fixture.' },
        body: '**' + position + ' of the page**\n\n' + Array.from({ length: auto || growing || legacyAuto ? 2 : 9 }, (_, index) =>
          `Note ${index + 1}. The reading window holds the full workshop plan and its schedule.`).join('\n\n'),
      });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      const id = receipt.result.message_id, dossier = position === 'bottom';
      const layout = { id, x, y, width: 330, height: auto || growing || legacyAuto ? null : 220, folded: legacy, dossier };
      const context = await browser.newContext({ viewport: screen, reducedMotion: motion,
        colorScheme: look === 'black' ? 'dark' : 'light' });
      try {
        await context.addInitScript(({ storageKey, layout, look, topic }) => {
          localStorage.setItem('theseus-look', look);
          if (!localStorage.getItem(storageKey)) {
            localStorage.setItem(storageKey, JSON.stringify({ [topic]: [{ ...layout, seen: Date.now() }] }));
          }
        }, { storageKey, layout, look, topic });
        const page = await context.newPage();
        page.setDefaultTimeout(8500);
        page.on('pageerror', error => frame.failures.push(error.message));
        const panel = page.locator(dossier ? `[data-window-dossier="${id}"]` : `[data-window-message="${id}"]`);
        const title = panel.locator('.message-window-title');
        const body = panel.locator('.message-window-body');
        const box = () => panel.evaluate(element => {
          const { x, top, bottom, height } = element.getBoundingClientRect();
          return { x, top, bottom, height };
        });
        const stored = () => page.evaluate(({ storageKey, topic }) =>
          JSON.parse(localStorage.getItem(storageKey))[topic][0], { storageKey, topic });
        const shot = name => page.screenshot({ path: join(output, key + '-' + name + '.png') });
        const waitForEntry = message => body.locator(`[data-id="${message}"]`).waitFor({ state: 'attached' });
        const replyToWindow = async content => {
          const reply = await control({ method: 'agent_message', sender: agent, join: true,
            topic_id: topic, operation_id: topic + '-growth', reply_to: id, addressees: [actor],
            reply_without_quote: 'An additional part of the workshop plan.', body: content,
          });
          assert.equal(reply.status, 'committed', JSON.stringify(reply));
          await waitForEntry(reply.result.message_id);
          return reply.result.message_id;
        };
        const dragBy = async (dx, dy) => {
          const rect = await title.boundingBox();
          const left = rect.x + rect.width / 2, top = rect.y + rect.height / 2;
          await page.mouse.move(left, top);
          await page.mouse.down();
          await page.mouse.move(left + dx, Math.max(1, top + dy), { steps: 6 });
          await page.mouse.up();
        };

        frame.phase = 'restore full-size placement';
        await page.goto(origin + '/?topic=' + topic);
        await page.locator('body[data-ready=true]').waitFor();
        assert.equal(await page.locator('html').getAttribute('data-look'), look);
        if (legacy) {
          frame.phase = 'move and reopen an older folded record';
          await title.waitFor();
          assert.equal(await title.getAttribute('aria-expanded'), 'false');
          assert.equal((await stored()).expandedHeight, undefined);
          frame.after = await box();
          near(frame.after.top, y, 'the older bar retains its saved top');
          await dragBy(0, 64);
          frame.moved = await box();
          near(frame.moved.bottom, frame.after.bottom + 64, 'the older bar moves down');
          await page.reload();
          await title.waitFor();
          near((await box()).bottom, frame.moved.bottom, 'reload retains the older moved bar position');
          await title.press('Enter');
          await body.waitFor();
          frame.expanded = await box();
          near(frame.expanded.bottom, frame.moved.bottom, 'the older window reopens above the moved bar');
          assert.ok(frame.expanded.height > frame.after.height, 'the older window restores its content');
          if (!legacyAuto) near(frame.expanded.height, layout.height, 'the older window retains its full height');
          near((await stored()).y, frame.expanded.top, 'expanded placement replaces the older bar top');
          assert.equal((await stored()).height, layout.height);
          assert.deepEqual(frame.failures, []);
          frame.passed = true;
          continue;
        }
        await body.waitFor();
        const longReply = auto && await replyToWindow(Array.from({ length: 30 }, (_, index) =>
          `Update ${index + 1}. The reading window holds the full workshop plan and its schedule.`).join('\n\n'));
        frame.before = await box();
        near(frame.before.top, y, 'full-size starting top');
        if (auto) near(frame.before.bottom, screen.height - 8, 'content reaches the lower viewport margin');
        await shot('open');

        frame.phase = 'bottom edge';
        await title.press('Enter');
        assert.equal(await title.getAttribute('aria-expanded'), 'false');
        await body.waitFor({ state: 'hidden' });
        frame.after = await box();
        assert.ok(frame.after.height < frame.before.height);
        if (motion === 'reduce') assert.equal(await panel.evaluate(node => node.getAnimations().length), 0);
        await shot('folded');
        if (mode === 'control') {
          near(frame.after.top, frame.before.top, 'old fold held the top');
          continue;
        }
        near(frame.after.bottom, frame.before.bottom, 'fold keeps the bottom edge');
        const kept = await stored();
        near(kept.y, frame.before.top, 'the folded record keeps the full-size top');
        assert.equal(kept.height, layout.height);
        if (growing) {
          frame.phase = 'content growth while folded';
          await replyToWindow('The updated schedule includes extra breaks.\n\nBring the handouts and note which items need a response.');
          await title.press('Enter');
          frame.expanded = await box();
          assert.ok(frame.expanded.height > frame.before.height, 'the window fits the new content');
          near(frame.expanded.bottom, frame.after.bottom, 'content growth restores above the bar');
          assert.deepEqual(frame.failures, []);
          frame.passed = true;
          continue;
        }
        await title.press('Enter');
        frame.expanded = await box();
        near(frame.expanded.top, frame.before.top, 'restore grows above the bar');
        await title.press('Enter');
        near((await box()).bottom, frame.after.bottom, 'second fold keeps the same bottom');

        if (position === 'top') {
          frame.phase = 'top margin';
          await dragBy(0, -screen.height);
          near((await box()).top, 8, 'the bar stops at the top margin');
          await title.press('Enter');
          near((await box()).top, 8, 'full-size restore stops at the top margin');
        } else if (position === 'near-margin') {
          frame.phase = 'moved frame just above the top margin';
          await dragBy(0, 4 - frame.before.top);
          frame.moved = await box();
          near(frame.moved.bottom, frame.before.height + 4, 'the moved bar would reopen with a top of 4 px');
          await page.reload();
          await title.waitFor();
          assert.equal(await title.getAttribute('aria-expanded'), 'false');
          near((await box()).bottom, frame.moved.bottom, 'reload retains the folded position');
          await title.press('Enter');
          frame.reopened = await box();
          near(frame.reopened.top, 8, 'a moved frame respects the top margin after reload');
          near(frame.reopened.height, frame.before.height, 'clamping restores the full height');
        } else if (position === 'middle') {
          frame.phase = 'folded drag and reload';
          await dragBy(24, 64);
          frame.moved = await box();
          near(frame.moved.bottom, frame.after.bottom + 64, 'drag moves the folded bottom');
          near((await stored()).y, frame.before.top + 64, 'drag keeps a full-size top in storage');
          await page.reload();
          await page.locator('body[data-ready=true]').waitFor();
          await title.waitFor();
          assert.equal(await title.getAttribute('aria-expanded'), 'false');
          near((await box()).bottom, frame.moved.bottom, 'reload restores the moved bar bottom');
          await title.press('Enter');
          const restored = await box();
          near(restored.x, frame.moved.x, 'restore keeps the moved left edge');
          near(restored.bottom, frame.moved.bottom, 'a moved bar restores above its bottom edge');
          near(restored.height, frame.before.height, 'restore recovers the full height');
        } else if (auto) {
          frame.phase = 'viewport-clamped window moved up';
          await dragBy(0, -300);
          frame.moved = await box();
          near(frame.moved.bottom, frame.after.bottom - 300, 'move the viewport-clamped bar up');
          await title.press('Enter');
          frame.reopened = await box();
          near(frame.reopened.bottom, frame.moved.bottom, 'the auto-sized window restores above the moved bar');
          near(frame.reopened.height, frame.before.height, 'moving the bar keeps the visible full height');
          assert.equal((await stored()).height, null, 'the window keeps automatic sizing');
          await page.reload();
          await body.waitFor();
          await waitForEntry(longReply);
          frame.reloaded = await box();
          near(frame.reloaded.bottom, frame.moved.bottom, 'reload retains the restored open frame');
        } else if (position === 'bottom') {
          frame.phase = 'viewport resize away from Feed';
          // Stage the hidden layer while preserving the open window. A live
          // topic update then runs the app's normal Feed reveal.
          const hidden = page.locator('#message-windows[data-feed-hidden]');
          await page.locator('#message-windows').evaluate(layer => layer.setAttribute('data-feed-hidden', ''));
          await title.waitFor({ state: 'hidden' });
          await page.setViewportSize({ width: screen.width, height: screen.height - 100 });
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          const update = await control({ method: 'topic_state', topic_id: topic, operation_id: topic + '-reveal',
            args: { title: 'Floating windows after resizing' } });
          assert.equal(update.status, 'committed', JSON.stringify(update));
          await hidden.waitFor({ state: 'detached' });
          await title.waitFor();
          frame.resized = await box();
          near(frame.resized.bottom, screen.height - 108, 'the bar returns above the lower viewport margin');
          near(frame.resized.height, frame.after.height, 'the entire folded bar remains visible');
        }
        assert.deepEqual(frame.failures, []);
        frame.passed = true;
      } catch (error) {
        frame.error = error.message;
        throw error;
      } finally {
        await context.close();
      }
    }
  }
  assert.ok(cases.length);
} finally {
  await browser?.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(join(output, 'report.json'), JSON.stringify({ engine, mode, cases, fixtureExit, errors: errors() }, null, 2) + '\n');
  assert.deepEqual(fixtureExit, { code: 0, signal: null });
}
