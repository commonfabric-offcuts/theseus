import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, filter = ''] = process.argv.slice(2);
assert.ok(output && process.env.AIM_CHROME);
await mkdir(output, { recursive: true });
const results = [];

for (const [engine, launcher] of Object.entries({ chromium, webkit })) {
  for (const width of [1280, 390]) {
    const name = engine + '-' + width;
    if (!name.includes(filter)) continue;
    const phone = width === 390;
    const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    const context = await browser.newContext({ viewport: { width, height: 950 }, hasTouch: phone, reducedMotion: 'reduce' });
    const page = await context.newPage();
    const observer = await context.newPage();
    const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py', '--ask-review-1217']);
    const { control, exit, errors } = fixtureControl(child);
    const record = { name, commands: [], pageErrors: [], console: [], reloadReadCancellations: [] };
    results.push(record);
    let origin, reloading = false;
    page.on('pageerror', error => {
      const firstLine = (error.stack ?? error.message).split('\n')[0];
      if (engine === 'webkit' && reloading &&
          firstLine === `Fetch API cannot load ${origin}/api/view due to access control checks.`) {
        record.reloadReadCancellations.push(firstLine);
      } else record.pageErrors.push(firstLine);
    });
    observer.on('pageerror', error => record.pageErrors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') record.console.push(message.text()); });
    page.setDefaultTimeout(12_000);
    observer.setDefaultTimeout(12_000);
    page.on('request', request => {
      if (request.method() === 'POST' && request.url().endsWith('/api/command')) record.commands.push(request.postDataJSON());
    });
    const screenshot = state => page.screenshot({ path: join(output, name + '-' + state + '.png') });
    try {
      const ready = await control({ method: 'ready' });
      origin = ready.origin;
      const { ask } = await control({ method: 'ask-review-1217' });
      const path = '/?topic=t1';
      await page.goto(ready.origin + path);
      await observer.goto(ready.observer + path);
      await page.locator('body[data-ready=true]').waitFor();
      await observer.locator('body[data-ready=true]').waitFor();
      const reload = async () => {
        reloading = true;
        try { await page.reload(); }
        finally { reloading = false; }
        await page.locator('body[data-ready=true]').waitFor();
      };
      const press = locator => phone ? locator.tap() : locator.click();
      const pressCheck = async button => {
        const [response] = await Promise.all([
          page.waitForResponse(response => response.url().endsWith('/api/command') &&
            response.request().postDataJSON()?.kind === 'for_you.check'),
          press(button),
        ]);
        const receipt = await response.json();
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
        return page.locator(`#messages .message-card[data-id="${receipt.result.question_id}"]`);
      };
      const noWaitingDots = async card => {
        await card.getByText('Is this still needed?', { exact: true }).waitFor();
        await card.locator('.reply-wait').waitFor({ state: 'detached' });
      };
      const cover = page.locator('#messages .dossier-cover').filter({ hasText: 'Can the crew start on Monday?' }).first();
      const otherCover = observer.locator('#messages .dossier-cover').first();
      const waiting = cover.locator('.cover-reader-wait').filter({ hasText: 'Can the crew start on Monday?' });
      const check = waiting.getByRole('button', { name: 'Still needed?' });
      const choose = waiting.getByRole('button', { name: 'Wait a week' });
      const close = waiting.getByRole('button', { name: 'Close as stale' });
      await check.waitFor();
      if (phone) for (const button of [check, choose, close]) {
        const bounds = await button.boundingBox();
        assert.ok(bounds.width >= 44 && bounds.height >= 44, JSON.stringify(bounds));
      }
      assert.equal(await check.evaluate(el => el.previousElementSibling?.textContent), 'Close as stale');
      assert.equal(await close.evaluate(el => el.previousElementSibling?.textContent), 'Snooze');
      assert.equal(await otherCover.getByRole('button', { name: 'Still needed?' }).count(), 0);
      await screenshot('open');
      const firstCheck = await pressCheck(check);
      await firstCheck.locator('.reply-wait').waitFor();
      const pull = waiting.getByRole('button', { name: 'Pull back' });
      await pull.waitFor();
      await check.waitFor({ state: 'hidden' });
      assert.ok(await choose.isEnabled());
      await page.locator('#messages').getByText('Is this still needed?', { exact: true }).waitFor();
      assert.equal(await page.locator('#messages').getByText(/reason on stdin|aim-next withdraw/).count(), 0);
      if (phone) {
        const style = await pull.evaluate(button => {
          const range = document.createRange();
          range.selectNodeContents(button);
          const words = range.getBoundingClientRect(), target = button.getBoundingClientRect();
          const style = getComputedStyle(button);
          return { height: target.height, offset: Math.abs(words.top + words.height / 2 - target.top - target.height / 2),
            line: style.textDecorationLine, decoration: style.textDecorationStyle };
        });
        assert.ok(style.height >= 44 && style.offset <= 2.5, JSON.stringify(style));
        assert.equal(style.line, 'underline');
        assert.equal(style.decoration, 'dotted');
      }
      await screenshot('checking');
      await press(pull);
      await check.waitFor();
      await noWaitingDots(firstCheck);
      await reload();
      await noWaitingDots(firstCheck);
      await firstCheck.screenshot({ path: join(output, name + '-pulled-back-check.png') });
      await check.waitFor();
      await pressCheck(check);
      await pull.waitFor();
      await control({ method: 'for-you-checking-response-783', ask, withdraw: false });
      await waiting.getByText('Yes, I still need your answer.', { exact: false }).waitFor();
      const kept = waiting.locator('strong.ask-review-kept');
      await kept.waitFor();
      assert.equal(await kept.innerText(), 'Still needed');
      await screenshot('confirmed');
      const silentCheck = await pressCheck(waiting.getByRole('button', { name: 'Ask if still needed' }));
      await silentCheck.locator('.reply-wait').waitFor();
      await pull.waitFor();
      const { closed_ms: closedMs } = await control({ method: 'ask-review-1217-expire', ask });
      const closed = cover.locator('.cover-closed-asks');
      const openDetails = async sheet => {
        await sheet.locator('.cover-closed-asks').waitFor({ state: 'attached' });
        const toggle = sheet.locator('.cover-deep-toggle');
        if (await toggle.getAttribute('aria-expanded') === 'false') await press(toggle);
      };
      await openDetails(cover);
      await openDetails(otherCover);
      await closed.getByText('Closed without an answer', { exact: true }).waitFor();
      assert.match(await closed.innerText(), /You didn't answer, and nothing was decided/);
      assert.equal(await closed.locator('[data-result=chosen]').count(), 0);
      await waiting.waitFor({ state: 'hidden' });
      assert.equal(await page.locator('#messages').getByText(/wait on Ask .* closed after an hour/).count(), 0);
      assert.equal(await page.getByText(/wait on Ask .* closed after an hour/).count(), 0);
      await otherCover.getByText('Closed without an answer', { exact: true }).waitFor();
      assert.equal(await otherCover.getByRole('button', { name: 'Answer anyway' }).count(), 0);
      await noWaitingDots(silentCheck);
      await screenshot('closed');
      await reload();
      await noWaitingDots(silentCheck);
      await silentCheck.screenshot({ path: join(output, name + '-closed-check.png') });
      await openDetails(cover);
      await press(closed.getByRole('button', { name: 'Answer anyway' }));
      const [sent] = await Promise.all([
        page.waitForResponse(response => response.url().endsWith('/api/command') &&
          response.request().postDataJSON()?.kind === 'message.post'),
        press(closed.getByRole('button', { name: 'Wait a week', exact: true })),
      ]);
      const receipt = await sent.json();
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      const reply = await control({ method: 'ask-review-1217-reply', ask });
      assert.deepEqual(reply, { body: 'Wait a week', intent: 'tell', addressees: ['agent-a'] });
      assert.equal(record.commands.filter(command => command.kind === 'message.choose').length, 0);
      await page.clock.setFixedTime(new Date(closedMs + 24 * 60 * 60 * 1000 + 1));
      await page.evaluate(() => document.dispatchEvent(new Event('ask-review-age')));
      await cover.getByText('Settled', { exact: true }).waitFor();
      await press(cover.getByText('Settled', { exact: true }));
      await cover.getByText("You didn't answer, and nothing was decided.", { exact: false }).waitFor();
      await screenshot('settled');
      assert.deepEqual(record.pageErrors, []);
    } catch (error) {
      record.error = error.stack;
      await screenshot('failure').catch(() => {});
      throw error;
    } finally {
      await browser.close();
      child.stdin.end();
      record.fixtureExit = await exit;
      record.fixtureErrors = errors();
      await writeFile(join(output, 'report.json'), JSON.stringify(results, null, 2) + '\n');
    }
  }
}
