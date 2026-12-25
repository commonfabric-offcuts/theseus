// Reload a real narrow feed before the desktop media query restores saved windows.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'webkit'] = process.argv.slice(2);
const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['message-windows.mjs', 'stack-look.css', 'rails.css']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit, errors } = fixtureControl(fixture);
const narrow = { width: 740, height: 936 }, desktop = { width: 1440, height: 936 };
const topic = 'watershed', samples = [], problems = [];
let browser;
try {
  const { origin, actor, agent, instance_id } = await control({ method: 'ready' });
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'River survey' }] });
  const key = 'theseus-message-windows:' + JSON.stringify([instance_id, actor]);
  const saved = [];
  for (const [body, x, y, width] of [
    ['Pick up the field notes at noon.', 48, 100, 400],
    ['Survey the bank from the footbridge.', 510, 218, 432],
    ['Send the water samples tonight.', 1200, 336, 376],
  ]) {
    const receipt = await control({ method: 'agent_message', source: 'topic', topic_id: topic, sender: agent,
      operation_id: 'survey-' + x, body, read: true, join: !saved.length, divergence_reason: 'A separate survey task.' });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    const id = receipt.result.message_id;
    saved.push({ id, dossier: id, x, y, width, height: 340, folded: false, seen: Date.now() });
  }
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const pass of [1, 2]) {
    const page = await browser.newPage({ viewport: narrow, reducedMotion: 'reduce' });
    page.setDefaultTimeout(10000);
    try {
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      await page.evaluate(({ key, topic, saved }) => localStorage.setItem(key, JSON.stringify({ [topic]: saved })),
        { key, topic, saved });
      await page.reload();
      page.on('pageerror', error => problems.push(error.message));
      await page.locator('body[data-ready=true]').waitFor();
      const panels = page.locator('#message-windows > [data-window-message]');
      assert.equal(await panels.count(), 0);
      const served = await verifyPencilBuild(page, build);
      await page.setViewportSize(desktop);
      await panels.nth(2).locator('.message-card').first().waitFor();
      await page.locator('#things [data-open-dossier]').first().waitFor();
      await page.screenshot({ path: join(out, pass + '-restored.png') });
      const restored = await panels.evaluateAll(nodes => nodes.map(panel => {
        const { x, y, width } = panel.getBoundingClientRect();
        return { id: panel.dataset.windowMessage, x, y, width, z: Number(panel.style.zIndex) };
      }));
      const stored = await page.evaluate(({ key, topic }) => JSON.parse(localStorage.getItem(key))[topic], { key, topic });
      const sample = { served, restored, stored };
      samples.push(sample);
      console.log(engine, pass, JSON.stringify(restored));

      // Native horizontal drags must still honour the current rail and the right edge.
      const first = panels.first();
      const dragTo = async x => {
        const grip = await first.locator('.message-window-resize').boundingBox();
        const y = grip.y + grip.height / 2;
        await page.mouse.move(grip.x + 4, y);
        await page.mouse.down();
        await page.mouse.move(x, y, { steps: 8 });
        await page.mouse.up();
        return first.boundingBox();
      };
      const rail = await page.locator('#things').boundingBox();
      const shrunk = await dragTo(160);
      assert.ok(Math.abs(shrunk.width - rail.width) <= 1, 'user resize stops at the settled right rail width');
      const grown = await dragTo(desktop.width - 1);
      sample.resize = { minimum: rail.width, shrunk, grown };
      assert.equal(grown.x + grown.width, desktop.width - 8);
    } finally {
      await page.close();
    }
  }
  assert.deepEqual(problems, []);
  for (const { restored, stored } of samples) {
    const expected = saved.map(({ id, x, y, width }) => ({ id, x: Math.min(x, desktop.width - width - 8), y, width }));
    for (const rows of [restored, stored])
      assert.deepEqual(rows.map(({ id, x, y, width }) => ({ id, x, y, width })), expected);
    assert.ok(restored.every(({ z }, i) => !i || z > restored[i - 1].z), 'stacking follows saved order');
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
  await writeFile(join(out, 'results.json'), JSON.stringify({ engine, samples, problems }, null, 2));
}
