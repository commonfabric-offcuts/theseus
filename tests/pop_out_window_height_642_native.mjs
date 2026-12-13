import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, mode = 'candidate'] = process.argv.slice(2);
assert.ok(output && ['candidate', 'control'].includes(mode));
await mkdir(output, { recursive: true });
const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const rows = [];
let browser;

try {
  const { origin, agent } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const [width, height] of [[1280, 800], [1440, 900]]) {
    for (const colorScheme of ['light', 'dark']) {
      const variant = `${width}x${height}-${colorScheme}`;
      const topic = 'window-height-' + variant;
      await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop plans' }] });
      const commit = async args => {
        const receipt = await control({ topic_id: topic, sender: agent, ...args });
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
        return receipt.result;
      };
      const longText = Array.from({ length: 45 }, (_, i) =>
        `Workshop agenda ${i + 1}. Bring the plan and check the meeting room.`).join('\n\n');
      const post = (suffix, body) => commit({
        method: 'agent_message', join: true, operation_id: topic + suffix, body,
        source: 'topic', divergence_reason: 'Separate message and cover test windows.',
      });
      const message = (await post('-message', longText)).message_id;
      const root = (await post('-cover-root', 'Workshop cover')).message_id;
      await commit({
        method: 'stack_act', kind: 'stack.cover', message_id: root, operation_id: topic + '-cover',
        args: { stands: 'Workshop preparations', sections: { what: longText } },
      });
      const page = await browser.newPage({ viewport: { width, height }, colorScheme, reducedMotion: 'reduce' });
      const pageErrors = [];
      page.on('pageerror', error => pageErrors.push(error.message));
      page.setDefaultTimeout(8500);
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();

      const drag = async (from, x, y) => {
        await page.mouse.move(from.x, from.y);
        await page.mouse.down();
        await page.mouse.move(x, y, { steps: 8 });
        await page.mouse.up();
      };
      const capture = (panel, name) => panel.screenshot({ path: join(output, variant + '-' + name + '.png') });
      const windows = [
        {
          kind: 'message',
          source: page.locator(`#messages .message-card[data-id="${message}"]`),
          open: page.locator(`#messages .message-card[data-id="${message}"]`).getByRole('button', { name: 'Pop out message', exact: true }),
          panel: page.locator(`.message-window[data-window-message="${message}"]`),
        },
        {
          kind: 'cover',
          source: page.locator(`[data-cover-window-source="${root}"]`),
          open: page.locator(`[data-cover-window-source="${root}"]`).getByRole('button', { name: 'Pop out cover' }),
          panel: page.locator(`.message-window[data-window-cover="${root}"]`),
        },
      ];

      for (const { kind, source, open, panel } of windows) {
        await source.hover();
        await open.click();
        await panel.waitFor();
        const heading = panel.locator('.message-window-header');
        const title = panel.locator('.message-window-title');
        const body = panel.locator('.message-window-body');
        const fillBody = () => body.evaluate(el => {
          const content = el.ownerDocument.createElement('div');
          content.textContent = 'Extra workshop notes';
          content.style.cssText = 'min-height:1400px;flex:none';
          el.append(content);
        });
        await fillBody();
        const before = await panel.boundingBox();
        assert.equal(Math.round(before.width), 400);
        if (mode === 'control') {
          assert.ok(before.height <= height * 0.7 + 1, `${variant} ${kind} old unresized cap`);
          rows.push({ variant, kind, unresized: before.height });
          await panel.getByRole('button', { name: /^(Close|Bring back) \(Esc\)$/ }).click();
          continue;
        }
        assert.ok(Math.abs(before.y + before.height - (height - 8)) <= 1,
          `${variant} ${kind} automatic height fits the screen: ${JSON.stringify(before)}`);
        const header = await heading.boundingBox();
        await drag({ x: header.x + 54, y: header.y + 8 }, 494, 20);
        const initial = await panel.boundingBox();
        assert.ok(initial.height > height * 0.9);
        const handle = await panel.locator('.message-window-resize').boundingBox();
        const start = { x: handle.x + 9, y: handle.y + 9 };
        const target = Math.round(height * 0.9);
        const railWidth = (await page.locator('#things').boundingBox()).width;
        assert.ok(railWidth > 0 && railWidth < initial.width);
        await drag(start, start.x - initial.width + railWidth - 32, start.y + target - initial.height);
        const sized = await panel.boundingBox();
        assert.ok(Math.abs(sized.width - railWidth) <= 1, `${variant} ${kind} uses the measured rail width`);
        assert.ok(Math.abs(sized.height - target) <= 2, `${variant} ${kind} wants ${target}, got ${sized.height}`);
        assert.ok(sized.y + sized.height <= height - 8 + 1);
        assert.ok(await body.evaluate(el => {
          el.scrollTop = 80;
          return el.scrollTop > 0;
        }), `${variant} ${kind} tall content still scrolls inside`);
        await capture(panel, kind);
        await title.press('Enter');
        assert.ok((await panel.boundingBox()).height < 80);
        await title.press('Enter');
        assert.ok(Math.abs((await panel.boundingBox()).height - target) <= 2);

        await page.reload();
        await panel.waitFor();
        // The fixture's tall contents do not survive reload. Restore them
        // to verify the saved ceiling once the window has enough to show.
        await fillBody();
        assert.ok(Math.abs((await panel.boundingBox()).height - target) <= 2);
        const shorter = height - 220;
        await page.setViewportSize({ width, height: shorter });
        await page.reload();
        await panel.waitFor();
        await fillBody();
        const clamped = await panel.boundingBox();
        assert.ok(clamped.height > shorter * 0.7 && clamped.y + clamped.height <= shorter - 7);
        await page.setViewportSize({ width, height });
        await page.reload();
        await panel.waitFor();
        await fillBody();
        assert.ok(Math.abs((await panel.boundingBox()).height - target) <= 2);
        rows.push({ variant, kind, unresized: before.height, dragged: sized.height, clamped: clamped.height,
          width: sized.width, railWidth });
        await panel.getByRole('button', { name: /^(Close|Bring back) \(Esc\)$/ }).click();
      }
      assert.deepEqual(pageErrors, []);
      await page.close();
    }
  }
} finally {
  await writeFile(join(output, 'result.json'), JSON.stringify(rows, null, 2) + '\n');
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
