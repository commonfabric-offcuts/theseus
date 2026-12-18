import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2], results = [];
await mkdir(output, { recursive: true });

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch(engine === chromium ? { executablePath: process.env.AIM_CHROME } : {});
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness']);
  const fixture = fixtureControl(child);
  try {
    const { origin } = await fixture.control({ method: 'ready' });
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const look = engine === chromium ? 'black' : 'paper';
    await page.addInitScript(look => localStorage.setItem('theseus-look', look), look);
    const cases = [
      ['INVALID_ARGUMENT', 'INVALID_ARGUMENT: Choose a recipient.', 'Check the message and its recipients.', 'Choose a recipient.'],
      ['FORBIDDEN', 'Only the author can post here.', 'Only the author can post here.', ''],
      ['DATABASE_BUSY', 'DATABASE_BUSY', 'Theseus is busy. Try again in a moment.', ''],
      ['NEW_CODE', 'Choose a smaller PDF (NEW_CODE).', "Theseus couldn't send this message.", 'Choose a smaller PDF.'],
    ];
    // Refuse each attempt at preparation so the fixture never holds a reserved draft.
    let sent = 0;
    await page.route(url => url.pathname === '/api/command', route => {
      const command = route.request().postDataJSON();
      if (command.kind !== 'submission.prepare') return route.continue();
      const [code, message] = cases[sent++];
      return route.fulfill({ json: { instance_id: command.instance_id, operation_id: command.operation_id,
        kind: command.kind, recorded: true, status: 'rejected', error: { code, message } } });
    });
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    const field = page.locator('#inline-writing-body');
    for (const [index, [code, , expectedReason, expectedDetail]] of cases.entries()) {
      const body = 'Please check the draft proposal, part ' + (index + 1) + '.';
      const name = engine.name() + '-' + look + '-' + index;
      if (!(await field.isVisible())) await page.locator('#new-message').click();
      await field.fill(body);
      await page.locator('#inline-send').click();
      const card = page.locator('[data-send-state="refused"]').filter({ hasText: body });
      await card.waitFor();
      if (await page.locator('#new-message-sheet[open]').count()) {
        await page.keyboard.press('Escape');
        await page.locator('#new-message-sheet[open]').waitFor({ state: 'hidden' });
      }
      await card.screenshot({ path: join(output, name + '-card.png') });
      const inline = await card.locator('.pending-send-reason').innerText();
      await card.locator('.pending-send-check').click();
      const review = page.locator('#review-content .pending-card').filter({ hasText: body });
      await review.waitFor();
      await review.screenshot({ path: join(output, name + '-review.png') });
      const reason = await review.locator('[data-refusal]').innerText();
      const detail = await review.locator('[data-refusal-detail]').textContent();
      results.push({ name, code, inline, reason, detail });
      assert.equal(await review.locator('pre').textContent(), body);
      assert.match(await review.locator('h3').innerText(), /^Not sent/);
      assert.equal(inline, expectedReason);
      assert.equal(reason, expectedReason);
      assert.equal(detail, expectedDetail);
      assert.equal(await review.locator('[data-refusal-detail]').isVisible(), Boolean(expectedDetail));
      await page.keyboard.press('Escape');
      await review.waitFor({ state: 'hidden' });
      assert.equal(sent, index + 1);
    }
    assert.deepEqual(errors, []);
  } catch (error) {
    await browser.contexts()[0]?.pages()[0]?.screenshot({ path: join(output, engine.name() + '-failure.png') });
    throw error;
  } finally {
    await browser.close();
    child.stdin.end();
    await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
    assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
  }
}
