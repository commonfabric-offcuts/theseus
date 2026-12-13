import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output] = process.argv.slice(2);
assert.ok(output && process.env.AIM_CHROME);
await mkdir(output, { recursive: true });

const results = [];
for (const phone of [false, true]) {
  const browser = await (phone ? webkit.launch() : chromium.launch({ executablePath: process.env.AIM_CHROME }));
  try {
    for (const colorScheme of ['light', 'dark']) {
      const width = phone ? 390 : 1280;
      const label = `${width}-${colorScheme}`;
      const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
      const { control, exit, errors } = fixtureControl(child);
      const context = await browser.newContext({
        viewport: { width, height: 844 }, colorScheme, hasTouch: phone, reducedMotion: 'reduce',
      });
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      try {
        const { origin } = await control({ method: 'ready' });
        const { asks, sent_ms: sentMs } = await control({ method: 'for-you-checking-783' });
        const pageErrors = [];
        const decisions = [], checkingReads = [];
        page.on('pageerror', error => pageErrors.push(error.message));
        page.on('request', request => {
          if (request.method() !== 'POST') return;
          if (request.url().endsWith('/api/view')) {
            const read = request.postDataJSON();
            if (read.name === 'for_you' && read.args?.checking_cursor) checkingReads.push(read.args.checking_cursor);
          }
          if (!request.url().endsWith('/api/command')) return;
          const command = request.postDataJSON();
          if (['for_you.check', 'for_you.uncheck'].includes(command?.kind))
            decisions.push([command.kind, command.target.ask_id, command.expected?.checking_question_id]);
        });
        await page.goto(`${origin}/?topic=t1`);
        await page.locator('body[data-ready=true]').waitFor();
        const chip = page.locator('#phone-for-you');
        const surface = page.locator(phone ? '#for-you-sheet' : '.for-you-window');
        const press = locator => phone ? locator.tap() : locator.click();
        await press(phone ? chip : surface.locator('.floating-window-title'));
        const ready = id => surface.locator(`.for-you-list-row[data-dossier="${id}"]`);
        const checking = surface.locator('.for-you-checking');
        const summary = checking.locator('summary');
        const screenshot = name => page.screenshot({ path: join(output, `${label}-${name}.png`) });

        async function check(ask) {
          await press(ready(ask).getByRole('button', { name: 'Still needed?', exact: true }));
          await ready(ask).waitFor({ state: 'detached' });
        }

        for (const ask of Object.values(asks)) await check(ask);
        await summary.filter({ hasText: /^Checking · 3$/ }).waitFor();
        if (phone) {
          await press(surface.getByRole('button', { name: 'Close For you' }));
          await chip.waitFor();
          await press(chip);
          const emptyTopic = await context.newPage();
          try {
            await emptyTopic.goto(`${origin}/?topic=t-checking-empty`);
            const checkingOnly = emptyTopic.getByRole('button', { name: 'For you', exact: true });
            await checkingOnly.tap();
            await emptyTopic.locator('#for-you-sheet summary').filter({ hasText: /^Checking · 3$/ }).waitFor();
          } finally {
            await emptyTopic.close();
          }
        }

        await press(summary);
        const pending = checking.locator('li');
        assert.equal(await pending.count(), 3);
        assert.equal(await checking.evaluate(element => element.closest('footer') !== null), true);
        const migration = pending.filter({ hasText: 'Keep the earlier migration script?' });
        await migration.getByText('· asked', { exact: false }).waitFor();
        assert.equal(await migration.locator('time').getAttribute('datetime'), new Date(sentMs).toISOString());
        await screenshot('checking');

        await press(migration.getByRole('button', { name: 'Pull back', exact: true }));
        await migration.waitFor({ state: 'detached' });
        await ready(asks.pull).waitFor();
        await summary.filter({ hasText: /^Checking · 2$/ }).waitFor();
        assert.equal(await ready(asks.pull).locator('.for-you-confirmed').count(), 0);
        await check(asks.pull);
        await migration.waitFor();
        await press(migration.getByRole('button', { name: 'Pull back', exact: true }));
        await ready(asks.pull).waitFor();

        const { sent_ms: confirmedMs } = await control({
          method: 'for-you-checking-response-783', ask: asks.confirm, withdraw: false,
        });
        const confirmed = ready(asks.confirm).locator('.for-you-confirmed');
        await confirmed.waitFor();
        const returned = ready(asks.confirm);
        await returned.getByRole('button', { name: 'Ask if still needed', exact: true }).waitFor();
        assert.equal(await returned.getByRole('button', { name: 'Still needed?', exact: true }).count(), 0);
        assert.match(await confirmed.textContent(), /^Still needed · confirmed /);
        assert.equal(await confirmed.locator('time').getAttribute('datetime'), new Date(confirmedMs).toISOString());
        assert.equal(await confirmed.evaluate(element => element.nextElementSibling.matches('.agent-card-wait-source')), true);
        const confirmationColors = () => confirmed.evaluate(element => {
          const { backgroundColor, color } = getComputedStyle(element);
          return [backgroundColor, color];
        });
        const lightYellow = ['rgb(255, 244, 217)', 'rgb(128, 91, 25)'];
        const darkYellow = ['rgb(61, 52, 32)', 'rgb(240, 207, 142)'];
        assert.deepEqual(await confirmationColors(), colorScheme === 'light' ? lightYellow : darkYellow);
        if (!phone && colorScheme === 'light') {
          await page.locator('.rail-foot [data-switch="look"] button[data-value="black"]').click();
          await page.locator('html[data-look="black"]').waitFor();
          assert.deepEqual(await confirmationColors(), darkYellow);
          await screenshot('black-confirmation');
        }
        await summary.filter({ hasText: /^Checking · 1$/ }).waitFor();
        await screenshot('confirmed');

        await control({ method: 'for-you-checking-response-783', ask: asks.withdraw, withdraw: true });
        await checking.waitFor({ state: 'hidden' });
        assert.equal(await ready(asks.withdraw).count(), 0);
        const pullCommands = decisions.filter(([, id]) => id === asks.pull);
        assert.deepEqual(pullCommands.map(([kind]) => kind),
          ['for_you.check', 'for_you.uncheck', 'for_you.check', 'for_you.uncheck']);
        assert.match(pullCommands[1][2], /^m-/);
        assert.match(pullCommands[3][2], /^m-/);
        assert.notEqual(pullCommands[1][2], pullCommands[3][2]);
        let paged = false;
        if (!phone && colorScheme === 'light') {
          const backlog = [];
          for (let index = 1; index <= 7; index++) {
            const { root } = await control({
              method: 'for-you-still-needed-781-boundary', text: `Checking backlog ${index}`, lead_ms: 60000,
            });
            backlog.push(root);
          }
          await control({ method: 'for-you-checking-page-783', asks: backlog });
          await summary.filter({ hasText: /^Checking · 7$/ }).waitFor();
          await press(summary);
          assert.equal(await pending.count(), 6);
          assert.deepEqual(checkingReads, []);
          await press(checking.getByRole('button', { name: 'Show more checking' }));
          await pending.filter({ hasText: 'Checking backlog 1' }).waitFor();
          assert.equal(await pending.count(), 7);
          assert.equal(checkingReads.length, 1);
          await control({ method: 'for-you-checking-response-783', ask: backlog.at(-1), withdraw: true });
          await summary.filter({ hasText: /^Checking · 6$/ }).waitFor();
          assert.equal(await pending.count(), 6);
          paged = true;
        }
        assert.deepEqual(pageErrors, []);
        results.push({ label, pullBackTwice: true, originalTime: true, confirmationTime: true, withdrawn: true, paged });
      } finally {
        await context.close();
        child.stdin.end();
        assert.deepEqual(await exit, { code: 0, signal: null }, errors());
      }
    }
  } finally {
    await browser.close();
  }
}
await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
console.log(JSON.stringify(results));
