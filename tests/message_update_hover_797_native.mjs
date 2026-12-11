import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const results = [];
for (const [label, width, scheme] of [['desktop', 1280, 'light'], ['phone', 390, 'dark']]) {
  const touch = label === 'phone';
  const browser = await (touch ? webkit.launch() : chromium.launch({ executablePath: process.env.AIM_CHROME }));
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
  const fixture = fixtureControl(child);
  try {
    const { origin } = await fixture.control({ method: 'ready' });
    const { topic, agent, own, person } = await fixture.control({ method: 'message-update-hover' });
    const page = await browser.newPage({
      viewport: { width, height: 900 }, hasTouch: touch, colorScheme: scheme, reducedMotion: 'reduce',
    });
    const requests = [];
    page.on('request', request => {
      if (!new URL(request.url()).pathname.endsWith('/command')) return;
      const envelope = request.postDataJSON();
      if (envelope?.kind === 'message.refresh') requests.push(envelope);
    });
    await page.goto(origin + '/?topic=' + topic);
    await page.locator('body[data-ready=true]').waitFor();
    const bar = page.locator('.message-bar');
    const update = bar.getByRole('button', { name: 'Ask for update' });
    const card = id => page.locator(`#messages .message-card[data-id="${id}"]`);
    const light = async id => {
      const lit = card(id).and(page.locator('.lit'));
      const preview = card(id).locator('.message-preview');
      if (touch) {
        if (!(await lit.isVisible() && await bar.isVisible())) await preview.tap();
      } else {
        await preview.hover();
      }
      await bar.waitFor();
      await lit.waitFor();
    };
    for (const id of [own, person]) {
      await light(id);
      assert.equal(await update.count(), 0, label + ': own and human cards have no update action');
    }

    await light(agent);
    await update.waitFor();
    const before = await bar.locator('button:visible').evaluateAll(buttons => buttons.map(button => button.dataset.act));
    await page.screenshot({ path: join(output, label + '-before.png') });
    assert.deepEqual(before, ['thumb', 'reply', 'update', 'keep', 'more'], label + ': hover bar action order');
    await bar.getByRole('button', { name: 'More for this message' }).click();
    const menu = page.locator('.message-menu-list');
    await menu.waitFor();
    assert.equal(await menu.getByText('Ask for update', { exact: true }).count(), 0, label + ': toolbar More has no duplicate');
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });

    for (let revision = 1; revision <= 2; revision++) {
      await light(agent);
      if (touch) await update.tap();
      else await update.click();
      const activity = card(agent).locator('.refresh-request-line');
      await activity.getByText('Tony asked Builder to update this message', { exact: false }).waitFor();
      assert.equal(await activity.count(), 1);
      assert.equal(await activity.locator('time').count(), 1);
      assert.equal(await update.getAttribute('aria-disabled'), 'true');
      assert.equal(requests.length, revision);
      assert.equal(requests.at(-1).target.message_id, agent);
      assert.equal(requests.at(-1).expected.message_revision, revision);
      const box = await update.boundingBox();
      assert.ok(box);
      if (touch) await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      else await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      assert.equal(requests.length, revision, 'pressing the waiting button leaves one request');
      if (revision === 1) await page.screenshot({ path: join(output, label + '-pending.png') });

      const body = revision === 1 ? 'The workshop opening is confirmed.' : 'Deliver the paperwork on Thursday.';
      const edit = await fixture.control({ method: 'message-update-hover-edit', message_id: agent, revision, body });
      assert.equal(edit.revision, revision + 1);
      await activity.getByText('Builder updated this message', { exact: false }).waitFor({ timeout: 15000 });
      await page.waitForFunction(() => document.querySelector('.message-bar [data-act=update]')?.getAttribute('aria-disabled') === 'false');
      assert.equal(await activity.locator('time').count(), 1);
      assert.equal(await activity.count(), 1);
      if (revision === 2) await page.screenshot({ path: join(output, label + '-updated.png') });
    }
    results.push({ label, before, targets: requests.map(({ target, expected }) => ({ target, revision: expected.message_revision })) });
    await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
    console.log(label + ': correct eligibility, toolbar order and two request/edit cycles');
  } finally {
    await browser.close();
    child.stdin.end();
    assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
  }
}
